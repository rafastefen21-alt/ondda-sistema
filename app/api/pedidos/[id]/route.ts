import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import type { OrderStatus } from "@/app/generated/prisma/client";
import { sendOrderStatusEmail } from "@/lib/email";
import { deductStockForOrder, restoreStockForOrder, STATUSES_WITH_STOCK_DEDUCTED } from "@/lib/stock";
import { autoGerarCobranca, cancelarCobrancasPedido } from "@/lib/cobranca-service";
import { mergeNotificacoes, renderNotifMessage, STATUS_TO_WA_KEY, STATUS_TO_MSG_KEY } from "@/lib/notificacoes";
import { zapiSendText } from "@/lib/zapi";

// A aprovação emite NF-e, aguarda a autorização e emite o boleto — pode levar
// alguns segundos. Amplia o limite de execução na Vercel.
export const maxDuration = 60;

const updateStatusSchema = z.object({
  status: z.enum([
    "RASCUNHO",
    "PENDENTE_APROVACAO",
    "APROVADO",
    "EM_PRODUCAO",
    "PRONTO",
    "EM_ENTREGA",
    "ENTREGUE",
    "CANCELADO",
  ]).optional(),
  internalNotes: z.string().optional().nullable(),
  cancelReason: z.string().optional(),
  scheduledDeliveryDate: z.string().optional().nullable(),
  // Edição completa (permitida apenas em RASCUNHO / PENDENTE_APROVACAO)
  clientId:        z.string().optional(),
  paymentMethod:   z.string().optional().nullable(),
  requestedDate:   z.string().optional().nullable(),
  deliveryAddress: z.string().optional().nullable(),
  notes:           z.string().optional().nullable(),
  items: z.array(z.object({
    productId: z.string(),
    quantity:  z.number().positive(),
    unitPrice: z.number().positive(),
    notes:     z.string().optional(),
  })).optional(),
});

// Status transition rules — allows skipping stages forward (for kanban drag)
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  RASCUNHO: ["PENDENTE_APROVACAO", "CANCELADO"],
  PENDENTE_APROVACAO: ["APROVADO", "CANCELADO"],
  APROVADO: ["EM_PRODUCAO", "PRONTO", "EM_ENTREGA", "ENTREGUE", "CANCELADO"],
  EM_PRODUCAO: ["PRONTO", "EM_ENTREGA", "ENTREGUE", "CANCELADO"],
  PRONTO: ["EM_ENTREGA", "ENTREGUE", "CANCELADO"],
  EM_ENTREGA: ["ENTREGUE", "CANCELADO"],
  ENTREGUE: [],
  CANCELADO: [],
};

// Who can transition to which statuses
const ROLE_STATUS_PERMISSIONS: Record<string, OrderStatus[]> = {
  SUPER_ADMIN: [
    "RASCUNHO",
    "PENDENTE_APROVACAO",
    "APROVADO",
    "EM_PRODUCAO",
    "PRONTO",
    "EM_ENTREGA",
    "ENTREGUE",
    "CANCELADO",
  ],
  TENANT_ADMIN: [
    "RASCUNHO",
    "PENDENTE_APROVACAO",
    "APROVADO",
    "EM_PRODUCAO",
    "PRONTO",
    "EM_ENTREGA",
    "ENTREGUE",
    "CANCELADO",
  ],
  GERENTE: ["APROVADO", "CANCELADO"],
  OPERADOR: ["EM_PRODUCAO", "PRONTO", "EM_ENTREGA", "ENTREGUE"],
  CLIENTE: ["PENDENTE_APROVACAO", "CANCELADO"],
};

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const order = await prisma.order.findFirst({
    where: {
      id,
      tenantId: session.user.tenantId,
      ...(session.user.role === "CLIENTE"
        ? { clientId: session.user.id }
        : {}),
    },
    include: {
      client: { select: { id: true, name: true, email: true } },
      approvedBy: { select: { name: true } },
      items: {
        include: {
          product: {
            select: { name: true, unit: true, imageUrl: true },
          },
        },
      },
      payments: { orderBy: { dueDate: "asc" } },
      invoices: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!order) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(order);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const parsed = updateStatusSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const order = await prisma.order.findFirst({
    where: {
      id,
      tenantId: session.user.tenantId,
      ...(session.user.role === "CLIENTE"
        ? { clientId: session.user.id }
        : {}),
    },
  });

  if (!order) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const currentStatus = order.status as OrderStatus;
  const updateData: Record<string, unknown> = {};

  // ── Edição completa do pedido (quando `items` está presente) ────────────────
  if (parsed.data.items !== undefined) {
    const canEdit = ["TENANT_ADMIN", "SUPER_ADMIN", "GERENTE"].includes(session.user.role);
    if (!canEdit) {
      return NextResponse.json({ error: "Sem permissão para editar pedido" }, { status: 403 });
    }
    if (!["RASCUNHO", "PENDENTE_APROVACAO"].includes(currentStatus)) {
      return NextResponse.json(
        { error: "Pedido só pode ser editado em Rascunho ou Aguardando aprovação" },
        { status: 400 },
      );
    }
    if (parsed.data.items.length === 0) {
      return NextResponse.json({ error: "O pedido deve ter ao menos 1 item" }, { status: 400 });
    }

    const d = parsed.data;
    const updatedOrder = await prisma.$transaction(async (tx) => {
      await tx.orderItem.deleteMany({ where: { orderId: id } });
      await tx.orderItem.createMany({
        data: d.items!.map((item) => ({
          orderId:   id,
          tenantId:  session.user.tenantId,
          productId: item.productId,
          quantity:  item.quantity,
          unitPrice: item.unitPrice,
          notes:     item.notes ?? null,
        })),
      });
      // Cast necessário: Zod usa string para enums/datas, Prisma espera seus tipos nativos
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const orderData: any = {
        ...(d.clientId              !== undefined ? { clientId:              d.clientId }                                                        : {}),
        ...(d.status                !== undefined ? { status:                d.status }                                                          : {}),
        ...(d.paymentMethod         !== undefined ? { paymentMethod:         d.paymentMethod   || null }                                         : {}),
        ...(d.requestedDate         !== undefined ? { requestedDate:         d.requestedDate   ? new Date(d.requestedDate)   : null }            : {}),
        ...(d.scheduledDeliveryDate !== undefined ? { scheduledDeliveryDate: d.scheduledDeliveryDate ? new Date(d.scheduledDeliveryDate) : null } : {}),
        ...(d.deliveryAddress       !== undefined ? { deliveryAddress:       d.deliveryAddress || null }                                         : {}),
        ...(d.notes                 !== undefined ? { notes:                 d.notes           ?? null }                                         : {}),
        ...(d.internalNotes         !== undefined ? { internalNotes:         d.internalNotes   ?? null }                                         : {}),
      };
      return tx.order.update({ where: { id }, data: orderData });
    });
    return NextResponse.json(updatedOrder);
  }

  // If only updating scheduledDeliveryDate (no status change)
  if (!parsed.data.status) {
    const canEdit = ["TENANT_ADMIN", "SUPER_ADMIN", "GERENTE"].includes(session.user.role);
    if (!canEdit) {
      return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
    }
    if ("scheduledDeliveryDate" in parsed.data) {
      updateData.scheduledDeliveryDate = parsed.data.scheduledDeliveryDate
        ? new Date(parsed.data.scheduledDeliveryDate)
        : null;
    }
  } else {
    const newStatus = parsed.data.status as OrderStatus;

    // Validate transition
    if (!ALLOWED_TRANSITIONS[currentStatus].includes(newStatus)) {
      return NextResponse.json(
        { error: `Transição de ${currentStatus} para ${newStatus} não permitida` },
        { status: 400 }
      );
    }

    // Validate role permission
    const rolePerms = ROLE_STATUS_PERMISSIONS[session.user.role] ?? [];
    if (!rolePerms.includes(newStatus)) {
      return NextResponse.json(
        { error: "Sem permissão para esta ação" },
        { status: 403 }
      );
    }

    // Cancelar dá baixa no boleto: depois de aprovado, só a equipe cancela.
    if (session.user.role === "CLIENTE" && !["RASCUNHO", "PENDENTE_APROVACAO"].includes(currentStatus)) {
      return NextResponse.json(
        { error: "Este pedido já foi confirmado. Fale com a equipe para cancelar." },
        { status: 403 },
      );
    }

    updateData.status = newStatus;

    if (parsed.data.internalNotes) updateData.internalNotes = parsed.data.internalNotes;
    if (parsed.data.cancelReason) updateData.cancelReason = parsed.data.cancelReason;

    if (newStatus === "APROVADO") {
      updateData.approvedAt = new Date();
      updateData.approvedById = session.user.id;
      if (parsed.data.scheduledDeliveryDate) {
        updateData.scheduledDeliveryDate = new Date(parsed.data.scheduledDeliveryDate);
      }
    }
    if (newStatus === "ENTREGUE") updateData.deliveredAt = new Date();
    if (newStatus === "CANCELADO") updateData.cancelledAt = new Date();
  }

  const updated = await prisma.order.update({
    where: { id },
    data: updateData,
    include: {
      items: { include: { product: { select: { name: true, unit: true } } } },
      client: {
        select: {
          name: true, email: true,
          decisorEmail: true, decisorNome: true,
          phone: true, decisorPhone: true,
        },
      },
      tenant: { select: { name: true, emailRemetente: true, zapiInstanceId: true, zapiToken: true, waApiBase: true, notificacoes: true } },
    },
  });

  // ── Movimentações de estoque (awaited — deve completar antes de retornar) ────
  if (parsed.data.status === "APROVADO") {
    try {
      await deductStockForOrder(session.user.tenantId, id);
    } catch (err) {
      console.error("[STOCK] erro ao descontar estoque:", err);
    }
    // Gera cobrança automaticamente ao aprovar (BOLETO Itaú ou link MP).
    // Precisa ser AWAITED: em serverless (Vercel) uma tarefa "fire-and-forget"
    // é descartada quando a função responde, antes de concluir.
    // autoGerarCobranca nunca lança (trata os próprios erros internamente).
    await autoGerarCobranca(id, session.user.tenantId);
  }
  if (
    parsed.data.status === "CANCELADO" &&
    (STATUSES_WITH_STOCK_DEDUCTED as readonly string[]).includes(currentStatus)
  ) {
    try {
      await restoreStockForOrder(session.user.tenantId, id);
    } catch (err) {
      console.error("[STOCK] erro ao restaurar estoque:", err);
    }
  }
  // Cancelou o pedido → baixa o boleto no Itaú e cancela a cobrança pendente.
  // Awaited pelo mesmo motivo da cobrança (serverless descarta tarefas soltas).
  let cobrancasCanceladas: Awaited<ReturnType<typeof cancelarCobrancasPedido>> | null = null;
  if (parsed.data.status === "CANCELADO") {
    cobrancasCanceladas = await cancelarCobrancasPedido(id, session.user.tenantId);
  }

  // ── Envia notificações se houve mudança de status ────────────────────────
  if (parsed.data.status) {
    const { client, tenant } = updated;
    const notif = mergeNotificacoes(tenant.notificacoes);
    const clientName = client.decisorNome ?? client.name ?? client.email;
    const shortId = updated.id.slice(-8).toUpperCase();

    // E-mail
    if (notif.email.statusAtualizado) {
      const recipients = [client.decisorEmail, client.email].filter(Boolean) as string[];
      const uniqueRecipients = [...new Set(recipients)];
      const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
      sendOrderStatusEmail(uniqueRecipients, {
        orderId:   updated.id,
        status:    parsed.data.status,
        tenantName: tenant.name,
        clientName,
        items: updated.items.map((i) => ({
          productName: i.product.name,
          quantity:    Number(i.quantity),
          unit:        i.product.unit,
          unitPrice:   Number(i.unitPrice),
        })),
        scheduledDeliveryDate: updated.scheduledDeliveryDate,
        appUrl,
      }, tenant.emailRemetente).catch((err) => console.error("[EMAIL] falha silenciosa:", err));
    }

    // WhatsApp
    const waKey  = STATUS_TO_WA_KEY[parsed.data.status];
    const msgKey = STATUS_TO_MSG_KEY[parsed.data.status];
    const phone  = client.phone ?? client.decisorPhone ?? null;
    if (
      waKey && msgKey &&
      notif.whatsapp[waKey] &&
      tenant.zapiInstanceId && tenant.zapiToken && phone
    ) {
      const msg = renderNotifMessage(notif.mensagens[msgKey], { nome: clientName, pedido: shortId });
      zapiSendText(
        { instanceId: tenant.zapiInstanceId, token: tenant.zapiToken, baseUrl: tenant.waApiBase },
        phone,
        msg,
      ).catch((e) => console.error("[WA] falha silenciosa:", e));
    }
  }

  return NextResponse.json(
    cobrancasCanceladas ? { ...updated, cobrancas: cobrancasCanceladas } : updated,
  );
}
