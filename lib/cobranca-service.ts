/**
 * Cobrança automática e emissão de boleto Itaú.
 *
 * - autoGerarCobranca: chamado ao aprovar o pedido. BOLETO+Itaú → emite boleto
 *   e envia por e-mail; PIX/cartão → link do Mercado Pago.
 * - emitirBoletoPagamento: emite o boleto Itaú para um pagamento JÁ existente
 *   (usado pelo botão "Gerar boleto Itaú" e reutilizado pelo fluxo automático).
 *
 * Nunca lança em autoGerarCobranca (falha silenciosa). emitirBoletoPagamento
 * lança para a rota reportar o erro ao operador.
 */

import { prisma } from "@/lib/prisma";
import { MercadoPagoConfig, Preference } from "mercadopago";
import { sendCobrancaEmail, sendBoletoEmail } from "@/lib/email";
import { mergeNotificacoes, renderNotifMessage } from "@/lib/notificacoes";
import { zapiSendText } from "@/lib/zapi";
import { emitirBoleto, proximoNossoNumero, baixarBoleto, carregarCredenciaisItau, consultarBoleto } from "@/lib/itau";
import { renderBoletoPdfById } from "@/lib/boleto-pdf";
import { autoEmitirNfe, aguardarAutorizacaoNfe } from "@/lib/nfe-service";

const fmtBrl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const fmtPct = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

/** Linhas impressas no boleto descrevendo multa e juros (vazio se isento). */
export function textoEncargos(e: { multaPct: number; jurosMesPct: number }): string[] {
  const partes: string[] = [];
  if (e.multaPct > 0)    partes.push(`multa de ${fmtPct(e.multaPct)}%`);
  if (e.jurosMesPct > 0) partes.push(`juros de ${fmtPct(e.jurosMesPct)}% ao mes`);
  return partes.length ? [`Apos o vencimento: ${partes.join(" + ")}`] : [];
}

/**
 * Emite o boleto Itaú para um pagamento existente e (opcionalmente) notifica o
 * cliente por e-mail (PDF anexado) e WhatsApp. Lança em caso de erro.
 */
export async function emitirBoletoPagamento(
  paymentId: string,
  tenantId: string,
  opts: { notificar?: boolean; nfNumero?: string | null; vencimento?: string | null } = {},
): Promise<{ nossoNumero: string; linhaDigitavel: string | null; codigoBarras: string | null }> {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, tenantId },
    include: {
      order: {
        include: {
          client: {
            select: {
              name: true, email: true, decisorEmail: true, nomeFantasia: true,
              phone: true, decisorPhone: true,
              cnpj: true, cpf: true, logradouro: true, numero: true, complemento: true,
              bairro: true, city: true, state: true, cep: true,
            },
          },
        },
      },
    },
  });
  if (!payment) throw new Error("Pagamento não encontrado.");
  if (payment.status === "PAGO") throw new Error("Este pagamento já está quitado.");
  if (payment.itauNossoNumero) throw new Error("Este pagamento já tem boleto Itaú gerado.");

  // ── Trava atômica de idempotência ──
  // Reivindica a emissão num único UPDATE condicional. Se outra chamada já
  // reivindicou (ou o boleto já existe), count === 0 e não emitimos de novo —
  // isso evita boletos duplicados quando aprovação e autorização da NF (ou
  // múltiplas consultas de status) disparam ao mesmo tempo.
  // Uma reivindicação "presa" há mais de 2 min é considerada abandonada e pode
  // ser retomada (ex.: processo anterior morreu antes de concluir).
  const STALE_MS = 2 * 60 * 1000;
  const claim = await prisma.payment.updateMany({
    where: {
      id: paymentId,
      tenantId,
      itauNossoNumero: null,
      OR: [
        { boletoEmitindoEm: null },
        { boletoEmitindoEm: { lt: new Date(Date.now() - STALE_MS) } },
      ],
    },
    data: { boletoEmitindoEm: new Date() },
  });
  if (claim.count === 0) {
    // Já está sendo emitido por outro processo, ou já foi emitido nesse meio-tempo.
    const cur = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: { itauNossoNumero: true, linhaDigitavel: true, codigoBarras: true },
    });
    if (cur?.itauNossoNumero) {
      return {
        nossoNumero: cur.itauNossoNumero,
        linhaDigitavel: cur.linhaDigitavel,
        codigoBarras: cur.codigoBarras,
      };
    }
    throw new Error("Boleto já está sendo emitido para este pagamento.");
  }

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      name: true, cnpj: true, emailRemetente: true,
      zapiInstanceId: true, zapiToken: true, waApiBase: true, notificacoes: true,
      itauClientId: true, itauClientSecret: true, itauCertificado: true,
      itauChavePrivada: true, itauAgencia: true, itauConta: true,
      itauContaDac: true, itauAmbiente: true,
      itauMultaPct: true, itauJurosMesPct: true, itauDiasCarencia: true,
    },
  });
  const itauPronto = !!(
    tenant?.itauClientId && tenant.itauClientSecret && tenant.itauCertificado &&
    tenant.itauChavePrivada && tenant.itauAgencia && tenant.itauConta && tenant.itauContaDac
  );
  if (!tenant || !itauPronto) {
    throw new Error("Itaú não configurado. Preencha as credenciais em Configurações → Integrações.");
  }

  const client = payment.order.client;
  const total = Number(payment.amount);
  const encargos = {
    multaPct:     Number(tenant.itauMultaPct),
    jurosMesPct:  Number(tenant.itauJurosMesPct),
    diasCarencia: tenant.itauDiasCarencia,
  };

  // Vencimento: usa o informado (edição na tela) ou o que já está no pagamento.
  let dueDate = payment.dueDate;
  if (opts.vencimento) {
    const d = new Date(`${opts.vencimento}T12:00:00`);
    if (!isNaN(d.getTime())) {
      dueDate = d;
      await prisma.payment.update({ where: { id: payment.id }, data: { dueDate } });
    }
  }

  let boleto: Awaited<ReturnType<typeof emitirBoleto>>;
  try {
    const nossoNumero = await proximoNossoNumero(tenantId);

    boleto = await emitirBoleto({
      tenantId,
      credenciais: {
        clientId:     tenant.itauClientId!,
        clientSecret: tenant.itauClientSecret!,
        certificado:  tenant.itauCertificado!,
        chavePrivada: tenant.itauChavePrivada!,
        agencia:      tenant.itauAgencia!,
        conta:        tenant.itauConta!,
        contaDac:     tenant.itauContaDac!,
        ambiente:     tenant.itauAmbiente ?? "Validacao",
      },
      nomeBeneficiario: tenant.name,
      cnpjBeneficiario: tenant.cnpj,
      pagador: {
        nome:        client.name ?? client.email,
        cnpj:        client.cnpj,
        cpf:         client.cpf,
        logradouro:  client.logradouro,
        numero:      client.numero,
        complemento: client.complemento,
        bairro:      client.bairro,
        cidade:      client.city,
        uf:          client.state,
        cep:         client.cep,
        email:       client.email,
      },
      valor:       total,
      vencimento:  dueDate,
      nossoNumero,
      seuNumero:   payment.orderId.slice(-10).toUpperCase(),
      mensagens:   [
        ...(opts.nfNumero ? [`Ref. NF-e no ${opts.nfNumero}`] : []),
        ...textoEncargos(encargos),
      ],
      encargos,
    });
  } catch (err) {
    // Libera a trava para permitir nova tentativa (não emitiu de fato).
    await prisma.payment.update({
      where: { id: payment.id },
      data: { boletoEmitindoEm: null },
    }).catch(() => {});
    throw err;
  }

  await prisma.payment.update({
    where: { id: payment.id },
    data: {
      itauNossoNumero: boleto.nossoNumero,
      itauIdBoleto:    boleto.idBoleto,
      linhaDigitavel:  boleto.linhaDigitavel,
      codigoBarras:    boleto.codigoBarras,
      boletoEmitindoEm: null,
      boletoMultaPct:    encargos.multaPct    as never,
      boletoJurosMesPct: encargos.jurosMesPct as never,
    },
  });

  if (opts.notificar && boleto.linhaDigitavel) {
    const notif = mergeNotificacoes(tenant.notificacoes);
    const clientName = client.nomeFantasia ?? client.name ?? client.email;
    const shortId = payment.orderId.slice(-8).toUpperCase();
    const recipients = [...new Set(
      [client.decisorEmail, client.email].filter(Boolean) as string[],
    )];
    const phone = client.phone ?? client.decisorPhone ?? null;

    let emailOk = false;
    let waOk = false;

    if (notif.email.cobrancaGerada && recipients.length) {
      const pdf = await renderBoletoPdfById(payment.id, tenantId);
      if (pdf) {
        emailOk = await sendBoletoEmail({
          to: recipients, tenantName: tenant.name, clientName, orderId: payment.orderId,
          total, linhaDigitavel: boleto.linhaDigitavel, pdf, dueDate,
          fromOverride: tenant.emailRemetente,
        });
      }
    }

    if (notif.whatsapp.cobrancaGerada && tenant.zapiInstanceId && tenant.zapiToken && phone) {
      const msg = renderNotifMessage(notif.mensagens.cobrancaGerada, {
        nome: clientName, pedido: shortId, valor: fmtBrl(total),
      }) + `\n\nBoleto (linha digitável):\n${boleto.linhaDigitavel}`;
      const r = await zapiSendText({ instanceId: tenant.zapiInstanceId, token: tenant.zapiToken, baseUrl: tenant.waApiBase }, phone, msg);
      waOk = r.success;
    }

    if (emailOk || waOk) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          ...(emailOk ? { boletoEmailEnviadoEm: new Date() } : {}),
          ...(waOk ? { boletoWhatsappEnviadoEm: new Date() } : {}),
        },
      });
    }
  }

  return boleto;
}

const agoraBr = () =>
  new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

/** Acrescenta uma linha ao histórico (notes) do pagamento. */
async function anotarPagamento(paymentId: string, linha: string): Promise<void> {
  const cur = await prisma.payment.findUnique({ where: { id: paymentId }, select: { notes: true } });
  const notes = [cur?.notes?.trim(), `[${agoraBr()}] ${linha}`].filter(Boolean).join("\n");
  await prisma.payment.update({ where: { id: paymentId }, data: { notes } });
}

/**
 * Baixa no Itaú o boleto de um pagamento e registra o resultado no histórico.
 * Em Validação (teste) não há nada registrado no banco — só anota.
 * Lança se o Itaú recusar a baixa (o chamador decide se segue ou não).
 */
async function baixarBoletoDoPagamento(
  payment: { id: string; itauNossoNumero: string },
  tenantId: string,
  motivo: string,
): Promise<void> {
  const cred = await carregarCredenciaisItau(tenantId);
  if (!cred) throw new Error("Itaú não configurado. Preencha as credenciais em Configurações → Integrações.");

  if (cred.ambiente !== "Efetivacao") {
    await anotarPagamento(payment.id, `Boleto NN ${payment.itauNossoNumero} descartado (${motivo}; ambiente de validação, nada registrado no Itaú).`);
    return;
  }

  const r = await baixarBoleto({ tenantId, credenciais: cred, nossoNumero: payment.itauNossoNumero });

  // 422 "título já baixado ou liquidado": o boleto não está mais em aberto no
  // Itaú. Descobre qual dos dois casos é antes de decidir.
  if (!r.ok && r.status === 422 && /baixado|liquidado/i.test(r.mensagem ?? "")) {
    let sit: Awaited<ReturnType<typeof consultarBoleto>> | null = null;
    try {
      sit = await consultarBoleto({ tenantId, credenciais: cred, nossoNumero: payment.itauNossoNumero });
    } catch (e) {
      console.error("[BAIXA-BOLETO] consulta falhou", e);
    }
    const texto = `${sit?.situacao ?? ""} ${sit?.motivoBaixa ?? ""}`.toUpperCase();
    const pago = /PAG|LIQUID/.test(texto);
    const baixado = !pago && /BAIX/.test(texto);
    console.log("[BAIXA-BOLETO] já baixado/liquidado", { nn: payment.itauNossoNumero, situacao: sit?.situacao, motivo: sit?.motivoBaixa, erro: sit?.erro });

    if (pago) {
      // O cliente já pagou — registra o pagamento e não reemite/cancela nada.
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: "PAGO", paidAt: new Date() },
      });
      await anotarPagamento(payment.id, `Boleto NN ${payment.itauNossoNumero} consta como PAGO no Itaú (${sit?.situacao ?? ""}) — pagamento marcado como pago (${motivo}).`);
      throw new Error(
        `O boleto ${payment.itauNossoNumero} já foi PAGO no Itaú. O pagamento foi marcado como pago no sistema e nenhum boleto novo foi gerado.`,
      );
    }
    if (baixado) {
      // Já estava baixado no banco (ex.: baixa manual pelo Bankline) — não há
      // boleto vivo, então é seguro seguir.
      await anotarPagamento(payment.id, `Boleto NN ${payment.itauNossoNumero} já estava baixado no Itaú (${sit?.motivoBaixa ?? sit?.situacao ?? ""}) — ${motivo}.`);
      return;
    }
    await anotarPagamento(payment.id, `Boleto NN ${payment.itauNossoNumero}: Itaú informa "já baixado ou liquidado", mas a consulta não confirmou qual (${sit?.erro ?? sit?.situacao ?? "sem resposta"}).`);
    throw new Error(
      `O Itaú informa que o boleto ${payment.itauNossoNumero} já foi baixado ou pago, mas não consegui confirmar qual dos dois. ` +
      `Confira no Itaú Empresas: se foi PAGO, use "Marcar pago"; se foi BAIXADO, tente novamente ou fale com o suporte.`,
    );
  }

  if (!r.ok) {
    console.error("[BAIXA-BOLETO] Itaú recusou", { paymentId: payment.id, nn: payment.itauNossoNumero, status: r.status, data: r.data });
    await anotarPagamento(payment.id, `FALHA ao baixar boleto NN ${payment.itauNossoNumero} no Itaú (${motivo}): HTTP ${r.status} ${r.mensagem ?? ""}`.trim());
    throw new Error(
      `O Itaú não aceitou a baixa do boleto ${payment.itauNossoNumero} (HTTP ${r.status})` +
      (r.mensagem ? `: ${r.mensagem}` : "") +
      `. Nada foi alterado — baixe o boleto pelo Bankline/Itaú Empresas ou tente novamente.`,
    );
  }
  console.log("[BAIXA-BOLETO] ok", { paymentId: payment.id, nn: payment.itauNossoNumero, motivo });
  await anotarPagamento(payment.id, `Boleto NN ${payment.itauNossoNumero} baixado no Itaú (${motivo}).`);
}

/**
 * Reemite o boleto: baixa o atual no Itaú e gera um novo com a data de
 * vencimento informada. Usado para corrigir a data de um boleto já emitido.
 *
 * A baixa é OBRIGATÓRIA: se o Itaú recusar, a reemissão é abortada e o boleto
 * atual permanece. Antes, a baixa era "best-effort" e dependia de um id que
 * nunca era gravado na emissão — o boleto antigo ficava vivo no Itaú e o
 * cliente recebia dois boletos do mesmo pedido.
 */
export async function reemitirBoletoPagamento(
  paymentId: string,
  tenantId: string,
  opts: { vencimento?: string | null } = {},
): Promise<{ nossoNumero: string; linhaDigitavel: string | null; codigoBarras: string | null }> {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, tenantId },
    select: { id: true, itauNossoNumero: true, itauIdBoleto: true, orderId: true, status: true },
  });
  if (!payment) throw new Error("Pagamento não encontrado.");
  if (payment.status === "PAGO") throw new Error("Este pagamento já está quitado.");

  if (payment.itauNossoNumero) {
    // Baixa o boleto atual no Itaú — lança (e aborta) se recusado.
    await baixarBoletoDoPagamento(
      { id: payment.id, itauNossoNumero: payment.itauNossoNumero },
      tenantId,
      `reemissão com vencimento ${opts.vencimento ?? "inalterado"}`,
    );

    // Limpa os dados do boleto antigo para permitir a nova emissão.
    await prisma.payment.update({
      where: { id: paymentId },
      data: {
        itauNossoNumero: null, itauIdBoleto: null, linhaDigitavel: null,
        codigoBarras: null, boletoEmailEnviadoEm: null, boletoWhatsappEnviadoEm: null,
        boletoEmitindoEm: null,
      },
    });
  }

  // Número da NF autorizada do pedido (para reimprimir no novo boleto).
  const nf = await prisma.invoice.findFirst({
    where: { orderId: payment.orderId, tenantId, status: "EMITIDA", number: { not: null } },
    select: { number: true },
  });

  return emitirBoletoPagamento(paymentId, tenantId, {
    notificar: true, vencimento: opts.vencimento, nfNumero: nf?.number ?? null,
  });
}

/**
 * Cancela as cobranças pendentes de um pedido cancelado: baixa no Itaú os
 * boletos ainda em aberto e marca os pagamentos como CANCELADO. Sem isso, o
 * boleto do pedido cancelado continua registrado (e cobrável) no banco.
 *
 * Nunca lança — devolve o que conseguiu e o que falhou, para a rota reportar.
 */
export async function cancelarCobrancasPedido(
  orderId: string,
  tenantId: string,
  motivo = "pedido cancelado",
): Promise<{ cancelados: number; baixados: string[]; falhas: string[] }> {
  const out = { cancelados: 0, baixados: [] as string[], falhas: [] as string[] };
  try {
    const pendentes = await prisma.payment.findMany({
      where: { orderId, tenantId, status: { in: ["PENDENTE", "VENCIDO"] } },
      select: { id: true, itauNossoNumero: true },
    });

    for (const p of pendentes) {
      if (p.itauNossoNumero) {
        try {
          await baixarBoletoDoPagamento({ id: p.id, itauNossoNumero: p.itauNossoNumero }, tenantId, motivo);
          out.baixados.push(p.itauNossoNumero);
        } catch (e) {
          console.error("[CANCELAR-COBRANCA] boleto não baixado:", p.itauNossoNumero, e);
          out.falhas.push(p.itauNossoNumero);
          // Mantém o pagamento PENDENTE com o boleto, para o operador resolver.
          continue;
        }
      }
      await prisma.payment.update({ where: { id: p.id }, data: { status: "CANCELADO" } });
      out.cancelados++;
    }
  } catch (err) {
    console.error("[CANCELAR-COBRANCA] erro inesperado:", err);
  }
  return out;
}

/**
 * Reenvia um boleto JÁ gerado ao cliente por e-mail (PDF anexado) e/ou
 * WhatsApp (linha digitável). Ação manual — não depende da config de
 * notificações. Retorna quais canais foram usados.
 */
export async function reenviarBoletoPagamento(
  paymentId: string,
  tenantId: string,
): Promise<{ email: boolean; whatsapp: boolean }> {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, tenantId },
    include: {
      order: {
        include: {
          client: {
            select: {
              name: true, email: true, decisorEmail: true, nomeFantasia: true,
              phone: true, decisorPhone: true,
            },
          },
        },
      },
    },
  });
  if (!payment) throw new Error("Pagamento não encontrado.");
  if (!payment.itauNossoNumero || !payment.linhaDigitavel) {
    throw new Error("Este pagamento não tem boleto Itaú gerado.");
  }

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      name: true, emailRemetente: true, zapiInstanceId: true, zapiToken: true, waApiBase: true,
    },
  });
  if (!tenant) throw new Error("Distribuidora não encontrada.");

  const client = payment.order.client;
  const clientName = client.nomeFantasia ?? client.name ?? client.email;
  const total = Number(payment.amount);
  const recipients = [...new Set(
    [client.decisorEmail, client.email].filter(Boolean) as string[],
  )];
  const phone = client.phone ?? client.decisorPhone ?? null;

  let email = false;
  let whatsapp = false;

  // E-mail com PDF anexado
  if (recipients.length) {
    const pdf = await renderBoletoPdfById(payment.id, tenantId);
    if (pdf) {
      email = await sendBoletoEmail({
        to: recipients, tenantName: tenant.name, clientName, orderId: payment.orderId,
        total, linhaDigitavel: payment.linhaDigitavel, pdf, dueDate: payment.dueDate,
        fromOverride: tenant.emailRemetente,
      });
    }
  }

  // WhatsApp com a linha digitável
  if (tenant.zapiInstanceId && tenant.zapiToken && phone) {
    const shortId = payment.orderId.slice(-8).toUpperCase();
    const msg =
      `Olá, ${clientName}! Segue o boleto do pedido #${shortId} — ${fmtBrl(total)}.\n\n` +
      `Linha digitável:\n${payment.linhaDigitavel}`;
    const r = await zapiSendText({ instanceId: tenant.zapiInstanceId, token: tenant.zapiToken, baseUrl: tenant.waApiBase }, phone, msg);
    whatsapp = r.success;
  }

  if (!email && !whatsapp) {
    throw new Error("Não foi possível enviar: cliente sem e-mail e sem WhatsApp válido.");
  }

  await prisma.payment.update({
    where: { id: payment.id },
    data: {
      ...(email ? { boletoEmailEnviadoEm: new Date() } : {}),
      ...(whatsapp ? { boletoWhatsappEnviadoEm: new Date() } : {}),
    },
  });

  return { email, whatsapp };
}

export async function autoGerarCobranca(orderId: string, tenantId: string): Promise<void> {
  try {
    const [order, tenant] = await Promise.all([
      prisma.order.findFirst({
        where: { id: orderId, tenantId },
        include: {
          client: {
            select: {
              name: true, email: true, decisorEmail: true, nomeFantasia: true,
              phone: true, decisorPhone: true, prazoBoletoDias: true,
            },
          },
          items: { include: { product: { select: { name: true } } } },
          payments: { where: { status: { in: ["PENDENTE", "PAGO"] } } },
        },
      }),
      prisma.tenant.findUnique({
        where: { id: tenantId },
        select: {
          name: true, mpAccessToken: true, emailRemetente: true,
          zapiInstanceId: true, zapiToken: true, waApiBase: true, notificacoes: true,
          itauClientId: true, itauCertificado: true, itauChavePrivada: true,
          itauConta: true, itauContaDac: true, itauClientSecret: true, itauAgencia: true,
          focusNfeToken: true,
        },
      }),
    ]);

    if (!order || !tenant) return;
    if (order.payments.length > 0) {
      console.log("[COBRANCA-AUTO] já existe cobrança para pedido", orderId);
      return;
    }

    const total = order.items.reduce(
      (s, i) => s + Number(i.unitPrice) * Number(i.quantity), 0,
    );
    if (total <= 0) return;

    const metodo = order.paymentMethod ?? "PIX";
    const itauPronto = !!(
      tenant.itauClientId && tenant.itauClientSecret && tenant.itauCertificado &&
      tenant.itauChavePrivada && tenant.itauAgencia && tenant.itauConta && tenant.itauContaDac
    );
    const usaItau = metodo === "BOLETO" && itauPronto;
    const vaiCobrar = usaItau || !!tenant.mpAccessToken;

    // Vencimento: boleto usa o prazo do cliente; senão, 3 dias
    const dueDate = new Date();
    const prazo = order.client.prazoBoletoDias;
    if (metodo === "BOLETO" && typeof prazo === "number" && prazo > 0) {
      dueDate.setDate(dueDate.getDate() + prazo);
    } else {
      dueDate.setDate(dueDate.getDate() + 3);
    }

    // Cria o pagamento ANTES da NF-e, para a nota já sair com a forma de pagamento.
    const payment = vaiCobrar
      ? await prisma.payment.create({
          data: {
            tenantId, orderId, amount: total as never,
            method: metodo as never, dueDate, status: "PENDENTE",
          },
        })
      : null;

    // ── NF-e automática (toda aprovação, se a Focus estiver configurada) ──
    // A NF só "prende" o boleto se realmente entrou em processamento. Se nem
    // pôde ser emitida (dados fiscais faltando) ou foi rejeitada, o boleto sai.
    let nfNumero: string | null = null;
    let nfProcessando = false;
    if (tenant.focusNfeToken) {
      const invoiceId = await autoEmitirNfe(orderId, tenantId);
      if (invoiceId) {
        const r = await aguardarAutorizacaoNfe(invoiceId, tenantId);
        nfNumero = r.numero;
        nfProcessando = r.aindaProcessando;
      }
    }

    // ── BOLETO ITAÚ ──
    if (usaItau && payment) {
      // Só espera se a NF ainda está processando; o fallback emite quando ela
      // autorizar. Se a NF não pôde ser emitida ou foi rejeitada, o boleto sai
      // agora (sem o número).
      if (nfProcessando) {
        console.log("[COBRANCA-AUTO] boleto aguardando autorização da NF-e:", orderId);
        return;
      }
      try {
        await emitirBoletoPagamento(payment.id, tenantId, { notificar: true, nfNumero });
        console.log("[COBRANCA-AUTO] boleto Itaú gerado para pedido", orderId);
      } catch (err) {
        console.error("[COBRANCA-AUTO] boleto Itaú falhou (pagamento fica pendente):", err);
      }
      return;
    }

    // ── MERCADO PAGO (PIX/cartão) ──
    if (!tenant.mpAccessToken || !payment) return;

    const mpClient = new MercadoPagoConfig({ accessToken: tenant.mpAccessToken });
    const preferenceApi = new Preference(mpClient);
    const baseUrl = process.env.NEXTAUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "";

    const itemTitle =
      order.items.length === 1
        ? order.items[0].product.name
        : `Pedido #${orderId.slice(-6).toUpperCase()} — ${tenant.name}`;

    const preference = await preferenceApi.create({
      body: {
        items: [{ id: payment.id.slice(-30), title: itemTitle, quantity: 1, unit_price: total, currency_id: "BRL" }],
        external_reference: payment.id,
        notification_url: `${baseUrl}/api/webhooks/mercadopago`,
        back_urls: {
          success: `${baseUrl}/pedidos/${orderId}`,
          failure: `${baseUrl}/pedidos/${orderId}`,
          pending: `${baseUrl}/pedidos/${orderId}`,
        },
        auto_return: "approved",
        statement_descriptor: tenant.name.slice(0, 22),
      },
    });

    const checkoutUrl = preference.sandbox_init_point ?? preference.init_point ?? null;
    if (checkoutUrl) {
      const notif = mergeNotificacoes(tenant.notificacoes);
      const clientName = order.client.nomeFantasia ?? order.client.name ?? order.client.email;
      const shortId = orderId.slice(-8).toUpperCase();
      const recipients = [...new Set(
        [order.client.decisorEmail, order.client.email].filter(Boolean) as string[],
      )];
      const phone = order.client.phone ?? order.client.decisorPhone ?? null;

      if (notif.email.cobrancaGerada && recipients.length) {
        await sendCobrancaEmail(
          recipients, tenant.name, clientName, orderId, total,
          checkoutUrl, dueDate, tenant.emailRemetente,
        );
      }
      if (notif.whatsapp.cobrancaGerada && tenant.zapiInstanceId && tenant.zapiToken && phone) {
        const msg = renderNotifMessage(notif.mensagens.cobrancaGerada, {
          nome: clientName, pedido: shortId, valor: fmtBrl(total),
        });
        zapiSendText({ instanceId: tenant.zapiInstanceId, token: tenant.zapiToken, baseUrl: tenant.waApiBase }, phone, msg)
          .catch((e) => console.error("[COBRANCA-AUTO] WA error:", e));
      }
      console.log("[COBRANCA-AUTO] cobrança MP gerada para pedido", orderId);
    }
  } catch (err) {
    console.error("[COBRANCA-AUTO] erro inesperado:", err);
  }
}
