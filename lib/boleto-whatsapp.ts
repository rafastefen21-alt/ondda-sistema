/**
 * Envio do boleto por WhatsApp.
 *
 * A Meta só entrega texto livre a quem escreveu nas últimas 24h; fora disso a
 * API pode até responder 200 e a entrega falhar depois. Por isso: dentro da
 * janela vai texto; fora dela (ou na dúvida) vai o modelo aprovado.
 */
import { prisma } from "@/lib/prisma";
import { DEFAULT_NOTIFICACOES, mergeNotificacoes, renderNotifMessage } from "@/lib/notificacoes";
import { recordOutbound } from "@/lib/wa-inbox";
import { formatPhone, waConfigDoTenant, zapiSendTemplate, zapiSendText } from "@/lib/zapi";

// Folga de 1h para não cair na borda da janela de 24h.
const JANELA_MS = 23 * 3600_000;

const fmtBrl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Envia o boleto ao cliente. Nunca lança: devolve false e registra o motivo no log. */
export async function enviarBoletoWhatsapp(args: {
  tenantId: string;
  tenant: {
    name: string; notificacoes: unknown;
    zapiInstanceId: string | null; zapiToken: string | null; waApiBase: string | null;
  };
  phone: string;
  clientName: string;
  orderId: string;
  total: number;
  dueDate: Date;
  linhaDigitavel: string;
}): Promise<boolean> {
  const { tenantId, tenant, clientName, orderId, linhaDigitavel } = args;
  try {
    const cfg = waConfigDoTenant(tenant);
    if (!cfg) return false;

    const notif = mergeNotificacoes(tenant.notificacoes);
    const pedido = orderId.slice(-8).toUpperCase();
    const valor = fmtBrl(args.total);
    const vencimento = args.dueDate.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

    const convo = await prisma.waConversation.findUnique({
      where: { tenantId_phone: { tenantId, phone: formatPhone(args.phone) } },
      select: { id: true },
    });
    const recente = convo && await prisma.waMessage.findFirst({
      where: { conversationId: convo.id, direction: "IN", createdAt: { gte: new Date(Date.now() - JANELA_MS) } },
      select: { id: true },
    });

    let r;
    let corpo: string;
    if (recente) {
      // O texto padrão fala em "link enviado por e-mail", que não vale para boleto.
      const abertura = notif.mensagens.cobrancaGerada === DEFAULT_NOTIFICACOES.mensagens.cobrancaGerada
        ? `Olá, ${clientName}! Segue o boleto do pedido #${pedido}, no valor de ${valor}.`
        : renderNotifMessage(notif.mensagens.cobrancaGerada, { nome: clientName, pedido, valor });
      corpo = `${abertura}\n\nVencimento: ${vencimento}\n\nLinha digitável:\n${linhaDigitavel}`;
      r = await zapiSendText(cfg, args.phone, corpo);
    } else if (notif.lembretes.templateNome) {
      corpo = `[Boleto do pedido #${pedido} enviado: ${valor}, vence em ${vencimento}]`;
      r = await zapiSendTemplate(cfg, args.phone, {
        name: notif.lembretes.templateNome,
        language: notif.lembretes.templateIdioma || "pt_BR",
        bodyParams: [clientName, tenant.name.trim(), pedido, valor, vencimento, linhaDigitavel],
      });
    } else {
      console.error("[BOLETO-WA] fora da janela de 24h e sem modelo configurado", { orderId });
      return false;
    }

    const modo = recente ? "texto" : "modelo";
    if (!r.success) {
      console.error("[BOLETO-WA] falhou", { orderId, modo, erro: r.error });
      return false;
    }
    console.log("[BOLETO-WA] enviado", { orderId, modo });

    // Só em conversa que já existe, para não criar cards no CRM. Guarda o id da
    // mensagem: é o que permite receber o status de entrega pelo webhook.
    if (convo) {
      await recordOutbound(convo.id, {
        body: corpo, waMessageId: r.zapiMessageId, authorName: "Sistema (boleto)",
      }).catch((e) => console.error("[BOLETO-WA] enviado, mas não gravado no CRM:", e));
    }
    return true;
  } catch (err) {
    console.error("[BOLETO-WA] erro inesperado", { orderId, err });
    return false;
  }
}
