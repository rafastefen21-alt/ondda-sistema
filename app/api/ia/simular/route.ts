/**
 * POST /api/ia/simular — conversa de teste com a Ana, sem WhatsApp.
 * Body: { conversa: [{ de: "cliente" | "ana", texto }] }
 * Nada é enviado nem gravado: as ferramentas só descrevem o que fariam.
 */
import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { mergeIaAtendimento } from "@/lib/ia/ana-config";
import { lojaUrl, responderComoAna } from "@/lib/ia/ana";
import { precosPorCaixa } from "@/lib/ia/ana-precos";
import { montarHistorico } from "@/lib/ia/ana-whatsapp";

export const maxDuration = 60;

const schema = z.object({
  conversa: z.array(z.object({
    de: z.enum(["cliente", "ana"]),
    texto: z.string().max(4000),
  })).min(1).max(60),
});

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.tenantId) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  if (!["TENANT_ADMIN", "SUPER_ADMIN", "GERENTE"].includes(session.user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "A chave da API do Claude (ANTHROPIC_API_KEY) não está configurada no servidor." },
      { status: 400 },
    );
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Conversa inválida." }, { status: 400 });

  const tenant = await prisma.tenant.findUnique({
    where: { id: session.user.tenantId },
    select: { name: true, iaAtendimento: true, slug: true },
  });
  const cfg = mergeIaAtendimento(tenant?.iaAtendimento);

  const historico = montarHistorico(parsed.data.conversa.map((m) => ({
    direction: m.de === "cliente" ? "IN" : "OUT",
    body: m.texto,
    authorName: m.de === "ana" ? "Ana (IA)" : null,
    type: "text",
  })));
  if (!historico.length || historico[historico.length - 1].role !== "user") {
    return NextResponse.json({ error: "A última mensagem precisa ser do cliente." }, { status: 400 });
  }

  const eventos: Array<{ tipo: "texto" | "acao"; texto: string }> = [];
  const agora = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "full", timeStyle: "short" });

  try {
    const r = await responderComoAna({
      nome: cfg.nome,
      empresa: (tenant?.name ?? "Casa do Pão").trim(),
      lojaUrl: lojaUrl(tenant?.slug ?? "casa-do-pao-sp"),
      precosCaixa: await precosPorCaixa(session.user.tenantId),
      historico,
      contexto: [
        `Data e hora agora: ${agora} (horário de São Paulo).`,
        "Origem: chegou clicando num anúncio de amostra grátis (simulação de teste).",
        `Catálogo já enviado nesta conversa: ${parsed.data.conversa.some((m) => m.texto.startsWith("[Catálogo")) ? "sim" : "não"}.`,
        `Tabela de produtos (sem valores) já enviada: ${parsed.data.conversa.some((m) => m.texto.startsWith("[Tabela")) ? "sim" : "não"}.`,
      ].join("\n"),
      acoes: {
        async enviarTexto(baloes) {
          for (const b of baloes) eventos.push({ tipo: "texto", texto: b });
        },
        async enviarCatalogo() {
          eventos.push({ tipo: "acao", texto: "[Catálogo de produtos enviado em PDF]" });
          return cfg.catalogoUrl ? "Catálogo enviado com sucesso." : "Catálogo não configurado (simulação).";
        },
        async enviarTabela() {
          eventos.push({ tipo: "acao", texto: "[Tabela de produtos enviada em PDF, sem valores]" });
          return "Tabela de produtos enviada (sem valores). Agora mande o link da loja num balão só dele, para a pessoa consultar os valores: " + lojaUrl(tenant?.slug ?? "casa-do-pao-sp");
        },
        async registrarAmostra(d) {
          eventos.push({
            tipo: "acao",
            texto: `[Amostra registrada: ${d.estabelecimento} · ${d.tipoNegocio} · ${d.responsavel} · ${d.endereco}, ${d.cidade} · ${d.produtos.join(", ")}${d.observacoes ? ` · ${d.observacoes}` : ""}]`,
          });
          return "Pedido de amostra registrado no CRM. Responda ao cliente: \"Tudo certo! Já vou passar para a equipe para combinarmos a melhor forma de entrega da sua amostra.\"";
        },
        async chamarAtendente(motivo) {
          eventos.push({ tipo: "acao", texto: `[Conversa passada para a equipe: ${motivo}]` });
          return "Equipe avisada. Diga ao cliente, em uma frase, que alguém da equipe continua a conversa por aqui.";
        },
      },
    });
    return NextResponse.json({ eventos, ferramentas: r.ferramentas, recusou: r.recusou, usage: r.usage });
  } catch (err) {
    console.error("[ANA simulador] erro", err);
    const msg = err instanceof Anthropic.APIError ? `API do Claude: ${err.status} ${err.message}` : (err as Error).message;
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
