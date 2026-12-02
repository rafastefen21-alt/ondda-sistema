import { prisma } from "@/lib/prisma";
import type { StockMovementType } from "@/app/generated/prisma/client";

export type StockStatus = "OK" | "ALERTA" | "CRITICO";

/**
 * Esgotado para venda na loja e na Ana: produto com estoque controlado e saldo
 * zero ou negativo. Produto sem controle de estoque (sem StockItem) segue à venda,
 * para não esconder o catálogo de quem não usa o estoque do sistema.
 */
export function estaEsgotado(stockItem: { quantity: unknown } | null | undefined): boolean {
  return !!stockItem && Number(stockItem.quantity) <= 0;
}

export function getStockStatus(
  quantity: number,
  alertThreshold: number | null,
): StockStatus {
  if (quantity <= 0) return "CRITICO";
  if (alertThreshold !== null && quantity <= alertThreshold) return "ALERTA";
  return "OK";
}

/**
 * Ajusta o estoque de um produto (cria StockItem se não existir).
 * delta positivo = entrada, negativo = saída.
 */
export async function adjustStock({
  tenantId,
  productId,
  delta,
  type,
  reason,
  orderId,
}: {
  tenantId:  string;
  productId: string;
  delta:     number;
  type:      StockMovementType;
  reason?:   string;
  orderId?:  string;
}) {
  // Upsert do StockItem
  const item = await prisma.stockItem.upsert({
    where:  { productId },
    create: { tenantId, productId, quantity: 0 },
    update: {},
  });

  // Permite saldo negativo (venda antes da mercadoria chegar da fábrica).
  // Quando a carga chega e é dada entrada, o saldo se ajusta sozinho.
  const newQty = Number(item.quantity) + delta;

  const [updated] = await prisma.$transaction([
    prisma.stockItem.update({
      where: { id: item.id },
      data:  { quantity: newQty },
    }),
    prisma.stockMovement.create({
      data: {
        tenantId,
        stockItemId: item.id,
        type,
        quantity: delta,
        reason:   reason ?? null,
        orderId:  orderId ?? null,
      },
    }),
  ]);

  return updated;
}

/**
 * Desconta estoque de todos os itens de um pedido ao aprovar.
 * Chamado após mudança de status para APROVADO.
 */
export async function deductStockForOrder(
  tenantId: string,
  orderId:  string,
) {
  const order = await prisma.order.findFirst({
    where:   { id: orderId, tenantId },
    include: { items: true },
  });
  if (!order) return;

  await Promise.all(
    order.items.map((item) => {
      // Usa o tier label (salvo em notes) como unidade no motivo do movimento
      const unitLabel = item.notes ?? "un";
      return adjustStock({
        tenantId,
        productId: item.productId,
        delta:     -Number(item.quantity),
        type:      "SAIDA",
        reason:    `Pedido #${orderId.slice(-8).toUpperCase()} — ${Number(item.quantity)} ${unitLabel}`,
        orderId,
      });
    }),
  );
}

/**
 * Statuses que já tiveram o estoque descontado.
 * Ao cancelar um pedido nestes estados, o estoque deve ser restaurado.
 */
export const STATUSES_WITH_STOCK_DEDUCTED = [
  "APROVADO",
  "EM_PRODUCAO",
  "PRONTO",
  "EM_ENTREGA",
] as const;

/**
 * Restaura estoque de todos os itens de um pedido cancelado.
 * Só deve ser chamado se o pedido estava em um status que já havia descontado.
 */
export async function restoreStockForOrder(
  tenantId: string,
  orderId:  string,
) {
  const order = await prisma.order.findFirst({
    where:   { id: orderId, tenantId },
    include: { items: true },
  });
  if (!order) return;

  await Promise.all(
    order.items.map((item) =>
      adjustStock({
        tenantId,
        productId: item.productId,
        delta:     +Number(item.quantity),
        type:      "ENTRADA",
        reason:    `Pedido cancelado #${orderId.slice(-8).toUpperCase()} — estoque restaurado`,
        orderId,
      }),
    ),
  );
}
