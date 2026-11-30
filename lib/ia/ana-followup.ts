/**
 * Follow-up da Ana: quem conversou e não comprou recebe UMA mensagem entre 20 e
 * 23 h depois da última mensagem dele — ainda dentro da janela de 24 h da Meta.
 *
 * Não manda se: comprou, um humano já falou, foi passado para a equipe, pediu
 * amostra, ainda espera resposta, está fora do horário (8h–20h) ou a conversa é
 * anterior à ativação. A própria Ana lê a conversa e pode decidir não mandar.
 */
import { prisma } from "@/lib/prisma";
import { recordOutbound } from "@/lib/wa-inbox";
import { formatPhone, waConfigDoTenant, zapiSendText } from "@/lib/zapi";
import { variantesTelefone } from "@/lib/telefone";
import { ANA_AUTOR, mergeIaAtendimento } from "@/lib/ia/ana-config";
import { escreverFollowUp, lojaUrl } from "@/lib/ia/ana";
import { humanoAssumiu, montarHistorico } from "@/lib/ia/ana-whatsapp";
import { precosPorCaixa } from "@/lib/ia/ana-precos";
import { buscarCompra, codigoLoja, linkComCodigo, registrarCompra } from "@/lib/ia/ana-compra";
import { moverNoFunil } from "@/lib/funil-funiux";

const H = 3600_000;
export const FOLLOWUP_DE_MS = 20 * H;
export const FOLLOWUP_ATE_MS = 23 * H;
const POR_VEZ = 5;

export function dentroDoHorario(agora: Date): boolean {
  const h = Number(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }));
  return h >= 8 && h < 20;
}

const ultimaIn = (conversationId: string) => prisma.waMessage.findFirst({
  where: { conversationId, direction: "IN" },
  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  select: { id: true, createdAt: true },
});

/** Motivo para NÃO mandar agora (null = pode). Roda antes de escrever e de novo antes de enviar. */
async function impedimento(conversationId: string, agora: Date, vista?: string): Promise<string | null> {
  const c = await prisma.waConversation.findUnique({
    where: { id: conversationId },
    select: {
      tenantId: true, phone: true, clientId: true, createdAt: true, compraEm: true,
      amostraSolicitadaEm: true, iaPausadaAte: true, iaUltimaInVista: true,
      tenant: { select: { iaAtendimento: true } },
    },
  });
  if (!c) return "conversa não existe";
  const cfg = mergeIaAtendimento(c.tenant.iaAtendimento);
  if (!cfg.ativo || !cfg.followUpAtivo || !cfg.followUpDesde) return "follow-up desligado";
  if (c.createdAt < new Date(cfg.followUpDesde)) return "conversa anterior à ativação";
  if (c.clientId) return "cliente cadastrado";
  if (c.compraEm) return "já comprou";
  if (c.amostraSolicitadaEm) return "pediu amostra";
  if (c.iaPausadaAte) return "passada para a equipe";
  if (await humanoAssumiu(c.tenantId, c.phone)) return "equipe assumiu a conversa";
  const ult = await ultimaIn(conversationId);
  if (!ult) return "cliente nunca escreveu";
  if (c.iaUltimaInVista !== ult.id) return "cliente espera resposta";
  if (vista && ult.id !== vista) return "cliente escreveu agora";
  const idade = agora.getTime() - ult.createdAt.getTime();
  if (idade < FOLLOWUP_DE_MS || idade > FOLLOWUP_ATE_MS) return "fora da janela de 20 a 23 h";
  return null;
}

async function processar(conversationId: string): Promise<string> {
  const ult = await ultimaIn(conversationId);
  const antes = await impedimento(conversationId, new Date());
  if (antes) return antes;

  const compra = await buscarCompra(conversationId);
  if (compra) {
    await registrarCompra(conversationId, compra);
    return "comprou";
  }

  // Reserva: só uma execução trata esta conversa, e só uma vez na vida dela.
  const reserva = await prisma.waConversation.updateMany({
    where: { id: conversationId, followUpEm: null },
    data: { followUpEm: new Date(), followUpStatus: "processando" },
  });
  if (reserva.count === 0) return "já tratada";
  const fim = async (status: string) => {
    await prisma.waConversation.update({ where: { id: conversationId }, data: { followUpStatus: status } });
    return status;
  };

  try {
    const c = await prisma.waConversation.findUniqueOrThrow({
      where: { id: conversationId },
      include: {
        tenant: { select: { name: true, slug: true, zapiInstanceId: true, zapiToken: true, waApiBase: true, iaAtendimento: true } },
        messages: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 40,
          select: { direction: true, body: true, authorName: true, type: true },
        },
      },
    });
    const wa = waConfigDoTenant(c.tenant);
    if (!wa) return await fim("erro: whatsapp não configurado");
    const cfg = mergeIaAtendimento(c.tenant.iaAtendimento);
    const url = lojaUrl(c.tenant.slug);

    const texto = await escreverFollowUp({
      nome: cfg.nome, empresa: c.tenant.name.trim(), lojaUrl: url,
      precosCaixa: await precosPorCaixa(c.tenantId).catch(() => ""),
      historico: montarHistorico(c.messages.reverse()),
      nomePerfil: c.contactName,
    });
    if (!texto) return await fim("ana decidiu não enviar");

    // A escrita leva alguns segundos: confere tudo de novo antes de enviar.
    const agora = await impedimento(conversationId, new Date(), ult?.id);
    if (agora) return await fim(`cancelado: ${agora}`);
    if (!dentroDoHorario(new Date())) return await fim("cancelado: fora do horário");

    const final = linkComCodigo(texto, url, await codigoLoja(conversationId));
    const r = await zapiSendText(wa, c.phone, final);
    if (!r.success) return await fim(`erro: ${(r.error ?? "envio").slice(0, 120)}`);
    await recordOutbound(conversationId, { body: final, waMessageId: r.zapiMessageId, authorName: ANA_AUTOR });
    await fim("enviado");
    await moverNoFunil(conversationId, [{ acao: "followup" }]);
    return "enviado";
  } catch (err) {
    console.error("[FOLLOW-UP] erro", { conversationId, err });
    return await fim("erro").catch(() => "erro");
  }
}

/** Uma passada. Chamada a cada 15 minutos; pode rodar em dobro sem duplicar envio. */
export async function rodarFollowUps(agora = new Date()): Promise<Record<string, number>> {
  const resumo: Record<string, number> = {};
  const soma = (k: string) => { resumo[k] = (resumo[k] ?? 0) + 1; };
  const inicio = Date.now();

  const tenants = await prisma.tenant.findMany({
    where: { zapiToken: { not: null } },
    select: { id: true, iaAtendimento: true },
  });
  for (const t of tenants) {
    const cfg = mergeIaAtendimento(t.iaAtendimento);
    if (!cfg.ativo || !cfg.ativadoEm) continue;

    // 1) Quem comprou desde a última passada vai para "Venda feita".
    const desde = new Date(Math.max(Date.parse(cfg.ativadoEm), agora.getTime() - 30 * 24 * H));
    const abertas = await prisma.waConversation.findMany({
      where: { tenantId: t.id, compraEm: null, createdAt: { gte: desde }, messages: { some: { authorName: ANA_AUTOR } } },
      select: { id: true, phone: true, clientId: true },
      orderBy: { createdAt: "desc" },
      take: 2000,
    });
    // Uma consulta só: telefones de quem fez pedido no período. Só esses valem a checagem completa.
    const compradores = abertas.length ? await prisma.user.findMany({
      where: { tenantId: t.id, role: "CLIENTE", orders: { some: { createdAt: { gte: desde } } } },
      select: { id: true, phone: true, decisorPhone: true, financeiroPhone: true },
    }) : [];
    const ids = new Set(compradores.map((u) => u.id));
    const fones = new Set(compradores.flatMap((u) => [u.phone, u.decisorPhone, u.financeiroPhone])
      .flatMap((f) => (f ? variantesTelefone(formatPhone(f)) : [])));
    for (const c of abertas.filter((x) => (x.clientId && ids.has(x.clientId)) || variantesTelefone(x.phone).some((v) => fones.has(v)))) {
      if (Date.now() - inicio > 20_000) break;
      const compra = await buscarCompra(c.id);
      if (compra && await registrarCompra(c.id, compra)) soma("venda registrada");
    }

    // 2) Follow-up de quem não comprou.
    if (!cfg.followUpAtivo || !cfg.followUpDesde || !dentroDoHorario(agora)) continue;
    const candidatas = await prisma.waConversation.findMany({
      where: {
        tenantId: t.id, followUpEm: null, compraEm: null, clientId: null,
        amostraSolicitadaEm: null, iaPausadaAte: null,
        createdAt: { gte: new Date(cfg.followUpDesde) },
        messages: {
          some: { authorName: ANA_AUTOR },
        },
        AND: [
          { messages: { some: { direction: "IN", createdAt: { gte: new Date(agora.getTime() - FOLLOWUP_ATE_MS), lte: new Date(agora.getTime() - FOLLOWUP_DE_MS) } } } },
          { messages: { none: { direction: "IN", createdAt: { gt: new Date(agora.getTime() - FOLLOWUP_DE_MS) } } } },
        ],
      },
      select: { id: true },
      take: POR_VEZ * 4,
    });
    let tratadas = 0;
    for (const c of candidatas) {
      if (tratadas >= POR_VEZ || Date.now() - inicio > 40_000) break;
      const r = await processar(c.id);
      soma(r);
      if (r === "enviado" || r.startsWith("ana") || r.startsWith("erro") || r.startsWith("cancelado")) tratadas++;
    }
  }
  return resumo;
}
