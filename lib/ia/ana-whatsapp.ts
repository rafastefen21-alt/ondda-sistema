/**
 * Atendimento da Ana no WhatsApp (FUNIUX / Datafy — Meta Cloud API).
 *
 * Chamado pelo webhook (via `after`) a cada mensagem recebida:
 *  1. espera alguns segundos (mín. 3) para juntar as mensagens picadas;
 *  2. se chegou mensagem mais nova, sai — a invocação dela responde;
 *  3. confere se a Ana deve responder (ativa, lead, sem humano no meio);
 *  4. trava a conversa, responde, solta a trava;
 *  5. se o cliente escreveu enquanto ela respondia, repete o ciclo.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { recordOutbound } from "@/lib/wa-inbox";
import { zapiSendDocument, zapiSendText, zapiTyping } from "@/lib/zapi";
import { ANA_AUTOR, mergeIaAtendimento, type IaAtendimentoConfig } from "@/lib/ia/ana-config";
import { responderComoAna, type DadosAmostra } from "@/lib/ia/ana";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TRAVA_MS = 90_000;
const HISTORICO_MAX = 40;

/** Autor das mensagens automáticas do sistema (não é gente: não tira a Ana da conversa). */
const AUTORES_AUTOMATICOS = [ANA_AUTOR, "Sistema (boleto)"];

/** Um humano entrou na conversa no meio da resposta: a Ana para na hora. */
class HumanoAssumiu extends Error {}

/** O mesmo celular brasileiro com e sem o nono dígito (a Meta usa os dois formatos). */
export function variantesTelefone(phone: string): string[] {
  const m = phone.match(/^55(\d{2})(9?)(\d{8})$/);
  if (!m) return [phone];
  return [...new Set([phone, `55${m[1]}9${m[3]}`, `55${m[1]}${m[3]}`])];
}

/**
 * Alguém da equipe já escreveu para este número (celular, chat da FUNIUX ou
 * sistema)? Se sim, a conversa é da equipe para sempre: a Ana não volta.
 * Autor vazio conta como humano — na dúvida, ela fica quieta.
 */
export async function humanoAssumiu(tenantId: string, phone: string): Promise<boolean> {
  const m = await prisma.waMessage.findFirst({
    where: {
      conversation: { tenantId, phone: { in: variantesTelefone(phone) } },
      direction: "OUT",
      OR: [{ authorName: null }, { authorName: { notIn: AUTORES_AUTOMATICOS } }],
    },
    select: { id: true },
  });
  return !!m;
}

type Conversa = NonNullable<Awaited<ReturnType<typeof carregarConversa>>>;

async function carregarConversa(conversationId: string) {
  return prisma.waConversation.findUnique({
    where: { id: conversationId },
    include: {
      tenant: { select: { id: true, name: true, zapiInstanceId: true, zapiToken: true, waApiBase: true, iaAtendimento: true } },
      crmCard: { select: { createdAt: true } },
    },
  });
}

async function ultimaMensagem(conversationId: string, direction?: "IN") {
  return prisma.waMessage.findFirst({
    where: { conversationId, ...(direction ? { direction } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

/** A Ana deve responder esta conversa agora? */
async function podeResponder(c: Conversa, cfg: IaAtendimentoConfig): Promise<string | null> {
  if (!cfg.ativo) return "ia desativada";
  if (!c.tenant.zapiInstanceId || !c.tenant.zapiToken) return "whatsapp não configurado";
  if (cfg.publico !== "todos" && c.clientId) return "cliente cadastrado";
  if (cfg.publico === "novos") {
    // Número novo = a primeira conversa dele começou depois que a IA foi ligada
    // e ele não estava no CRM antes disso (card criado junto com a conversa).
    const desde = cfg.ativadoEm ? new Date(cfg.ativadoEm) : null;
    if (!desde || c.createdAt < desde) return "número já conhecido (conversa anterior à ativação)";
    if (c.crmCard && c.crmCard.createdAt.getTime() < c.createdAt.getTime() - 60_000) {
      return "número já estava no CRM";
    }
  }
  if (c.iaPausadaAte && c.iaPausadaAte > new Date()) return "pausada";
  if (await humanoAssumiu(c.tenant.id, c.phone)) return "equipe assumiu a conversa";
  return null;
}

/** Converte as mensagens gravadas no formato da API (cliente = user; Ana/equipe = assistant). */
export function montarHistorico(
  msgs: Array<{ direction: string; body: string; authorName: string | null; type: string }>,
): Anthropic.Beta.BetaMessageParam[] {
  const turnos: Array<{ role: "user" | "assistant"; partes: string[] }> = [];
  for (const m of msgs) {
    const role = m.direction === "IN" ? "user" : "assistant";
    let texto = m.body.trim();
    if (!texto) continue;
    if (role === "assistant" && m.authorName && m.authorName !== ANA_AUTOR) {
      texto = `[mensagem da equipe, ${m.authorName}]: ${texto}`;
    }
    const ultimo = turnos[turnos.length - 1];
    if (ultimo && ultimo.role === role) ultimo.partes.push(texto);
    else turnos.push({ role, partes: [texto] });
  }
  while (turnos.length && turnos[0].role !== "user") turnos.shift(); // a API exige começar pelo cliente
  return turnos.map((t) => ({ role: t.role, content: t.partes.join("\n") }));
}

function contextoAtendimento(c: Conversa, msgs: Array<{ body: string; direction: string }>): string {
  const agora = new Date().toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo", weekday: "long", day: "2-digit", month: "2-digit",
    year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const enviados = msgs.filter((m) => m.direction === "OUT").map((m) => m.body);
  const ref = (c.origemAnuncio ?? null) as { headline?: string; body?: string; source_type?: string } | null;
  const ddd = c.phone.startsWith("55") ? c.phone.slice(2, 4) : "";
  return [
    `Data e hora agora: ${agora} (horário de São Paulo).`,
    `Nome no perfil do WhatsApp: ${c.contactName ?? "não informado"} (pode não ser o nome real da pessoa).`,
    ddd ? `DDD do telefone: ${ddd}.` : "",
    ref
      ? `Origem: chegou clicando num anúncio${ref.headline ? ` com o título "${ref.headline}"` : ""}.`
      : "Origem: contato direto no WhatsApp.",
    `Catálogo já enviado nesta conversa: ${enviados.some((b) => b.startsWith("[Catálogo")) ? "sim" : "não"}.`,
    `Tabela de preços já enviada: ${enviados.some((b) => b.startsWith("[Tabela")) ? "sim" : "não"}.`,
    `Pedido de amostra já registrado: ${c.amostraSolicitadaEm ? "sim" : "não"}.`,
  ].filter(Boolean).join("\n");
}

async function anotarNoCard(cardId: string | null, linha: string, extra: Record<string, unknown> = {}) {
  if (!cardId) return;
  const card = await prisma.crmCard.findUnique({ where: { id: cardId }, select: { notes: true } });
  const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
  await prisma.crmCard.update({
    where: { id: cardId },
    data: { notes: [card?.notes?.trim(), `[${quando}] ${linha}`].filter(Boolean).join("\n"), ...extra },
  });
}

/** Uma rodada de resposta: monta histórico, chama a Ana e executa o que ela decidir. */
async function responder(c: Conversa, cfg: IaAtendimentoConfig) {
  const wa = { instanceId: c.tenant.zapiInstanceId!, token: c.tenant.zapiToken!, baseUrl: c.tenant.waApiBase };
  const recentes = await prisma.waMessage.findMany({
    where: { conversationId: c.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: HISTORICO_MAX,
    select: { direction: true, body: true, authorName: true, type: true, waMessageId: true },
  });
  const msgs = recentes.reverse();
  const historico = montarHistorico(msgs);
  if (!historico.length) return;

  const ultimoIn = [...msgs].reverse().find((m) => m.direction === "IN" && m.waMessageId)?.waMessageId ?? "";
  await zapiTyping(wa, ultimoIn);

  const resultado = await responderComoAna({
    nome: cfg.nome,
    empresa: c.tenant.name.trim(),
    historico,
    contexto: contextoAtendimento(c, msgs),
    acoes: {
      async enviarTexto(baloes) {
        for (const [i, texto] of baloes.entries()) {
          if (i > 0) {
            await zapiTyping(wa, ultimoIn);
            await sleep(Math.min(3500, 900 + texto.length * 25)); // ritmo de quem digita
          }
          if (await humanoAssumiu(c.tenant.id, c.phone)) throw new HumanoAssumiu();
          const r = await zapiSendText(wa, c.phone, texto);
          if (!r.success) throw new Error(`Falha ao enviar texto: ${r.error}`);
          await recordOutbound(c.id, { body: texto, waMessageId: r.zapiMessageId, authorName: ANA_AUTOR });
        }
      },
      async enviarCatalogo() {
        if (!cfg.catalogoUrl) return "O catálogo não está configurado. Diga que a equipe vai enviar o catálogo em seguida.";
        if (await humanoAssumiu(c.tenant.id, c.phone)) return "Não enviado: alguém da equipe assumiu a conversa. Pare por aqui.";
        const r = await zapiSendDocument(wa, c.phone, { link: cfg.catalogoUrl, filename: "Catálogo Casa do Pão 2026.pdf" });
        if (!r.success) return `Não foi possível enviar o catálogo (${r.error}). Diga que a equipe vai mandar em seguida.`;
        await recordOutbound(c.id, { body: "[Catálogo de produtos enviado em PDF]", waMessageId: r.zapiMessageId, authorName: ANA_AUTOR, type: "document" });
        return "Catálogo enviado com sucesso.";
      },
      async enviarTabela() {
        if (!cfg.tabelaUrl) return "A tabela não está configurada. Informe os preços pelo texto, se souber, e diga que a equipe envia a tabela.";
        if (await humanoAssumiu(c.tenant.id, c.phone)) return "Não enviado: alguém da equipe assumiu a conversa. Pare por aqui.";
        const r = await zapiSendDocument(wa, c.phone, { link: cfg.tabelaUrl, filename: "Tabela de Preços São Paulo 2026.pdf" });
        if (!r.success) return `Não foi possível enviar a tabela (${r.error}). Diga que a equipe vai mandar em seguida.`;
        await recordOutbound(c.id, { body: "[Tabela de preços São Paulo 2026 enviada em PDF]", waMessageId: r.zapiMessageId, authorName: ANA_AUTOR, type: "document" });
        return "Tabela enviada com sucesso.";
      },
      async registrarAmostra(d: DadosAmostra) {
        await prisma.waConversation.update({ where: { id: c.id }, data: { amostraSolicitadaEm: new Date() } });
        await anotarNoCard(
          c.crmCardId,
          `AMOSTRA SOLICITADA (via ${ANA_AUTOR}) — ${d.estabelecimento} (${d.tipoNegocio}). Recebe: ${d.responsavel}. ` +
          `Endereço: ${d.endereco}, ${d.cidade}. Produtos: ${d.produtos.join(", ")}.` +
          (d.observacoes ? ` Obs.: ${d.observacoes}` : ""),
          { stage: "ENVIO_AMOSTRA", tab: "NOVOS", leadName: d.estabelecimento },
        );
        return "Pedido de amostra registrado. A equipe vai entrar em contato por aqui para combinar o dia da entrega.";
      },
      async chamarAtendente(motivo: string) {
        await prisma.waConversation.update({
          where: { id: c.id },
          data: { iaPausadaAte: new Date(Date.now() + 48 * 3600_000), unreadCount: { increment: 1 } },
        });
        await anotarNoCard(c.crmCardId, `${ANA_AUTOR} passou para a equipe: ${motivo}`);
        return "Equipe avisada e a Ana vai parar de responder este contato. Diga ao cliente, em uma frase, que alguém da equipe continua a conversa por aqui.";
      },
    },
  });

  if (resultado.recusou && resultado.baloes.length === 0) {
    await prisma.waConversation.update({
      where: { id: c.id },
      data: { iaPausadaAte: new Date(Date.now() + 48 * 3600_000) },
    });
    await anotarNoCard(c.crmCardId, `${ANA_AUTOR} não respondeu esta mensagem (recusa do modelo). A equipe precisa assumir.`);
  }
  console.log("[ANA] respondeu", {
    conversationId: c.id, baloes: resultado.baloes.length, ferramentas: resultado.ferramentas,
    stop: resultado.stopReason, usage: resultado.usage,
  });
}

/**
 * Ponto de entrada (webhook). `inboundId` é a mensagem que disparou esta
 * chamada: se outra mais nova chegar durante a espera, esta sai.
 */
export async function processarConversaAna(conversationId: string, inboundId?: string): Promise<void> {
  let gatilho = inboundId;
  for (let rodada = 0; rodada < 3; rodada++) {
    const c0 = await carregarConversa(conversationId);
    if (!c0) return;
    const cfg = mergeIaAtendimento(c0.tenant.iaAtendimento);
    if (!cfg.ativo) return;

    await sleep(cfg.esperaSegundos * 1000);

    const ultimaIn = await ultimaMensagem(conversationId, "IN");
    if (!ultimaIn) return;
    if (gatilho && ultimaIn.id !== gatilho) return; // chegou mensagem mais nova: a chamada dela responde
    const ultima = await ultimaMensagem(conversationId);
    if (ultima?.direction === "OUT") return; // já respondido

    const c = await carregarConversa(conversationId);
    if (!c) return;
    const motivo = await podeResponder(c, cfg);
    if (motivo) {
      if (rodada === 0) console.log("[ANA] não responde", { conversationId, motivo });
      return;
    }

    // Trava: só uma resposta por vez na mesma conversa.
    const trava = await prisma.waConversation.updateMany({
      where: {
        id: conversationId,
        OR: [{ iaProcessandoDesde: null }, { iaProcessandoDesde: { lt: new Date(Date.now() - TRAVA_MS) } }],
      },
      data: { iaProcessandoDesde: new Date() },
    });
    if (trava.count === 0) return; // outra chamada está respondendo e vai pegar esta mensagem no próximo ciclo

    try {
      await responder(c, cfg);
    } catch (err) {
      if (err instanceof HumanoAssumiu) console.log("[ANA] parou: equipe assumiu no meio da resposta", { conversationId });
      else console.error("[ANA] erro ao responder", { conversationId, err });
      return;
    } finally {
      await prisma.waConversation.update({ where: { id: conversationId }, data: { iaProcessandoDesde: null } });
    }

    // O cliente escreveu enquanto a Ana respondia? Então responde de novo.
    const nova = await prisma.waMessage.findFirst({
      where: { conversationId, direction: "IN", createdAt: { gt: ultimaIn.createdAt } },
      select: { id: true },
    });
    if (!nova) return;
    gatilho = undefined;
  }
}
