/**
 * A pessoa que conversou com a Ana comprou?
 *
 * Duas pistas: o código do link da loja (`?w=`), que liga o pedido à conversa
 * mesmo que a pessoa cadastre outro telefone, e o telefone do cadastro.
 */
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { formatPhone } from "@/lib/zapi";
import { moverNoFunil } from "@/lib/funil-funiux";
import { variantesTelefone } from "@/lib/telefone";

const VALE = { notIn: ["CANCELADO", "RASCUNHO"] as ("CANCELADO" | "RASCUNHO")[] };

/** Código do link da loja desta conversa (cria na primeira vez). */
export async function codigoLoja(conversationId: string): Promise<string | null> {
  const c = await prisma.waConversation.findUnique({ where: { id: conversationId }, select: { lojaCodigo: true } });
  if (!c) return null;
  if (c.lojaCodigo) return c.lojaCodigo;
  const novo = crypto.randomBytes(8).toString("hex");
  // Condicional: duas respostas ao mesmo tempo não geram dois códigos.
  await prisma.waConversation.updateMany({ where: { id: conversationId, lojaCodigo: null }, data: { lojaCodigo: novo } });
  return (await prisma.waConversation.findUnique({ where: { id: conversationId }, select: { lojaCodigo: true } }))?.lojaCodigo ?? null;
}

/** Troca o link da loja no texto pelo link com o código da conversa. */
export function linkComCodigo(texto: string, url: string, codigo: string | null): string {
  if (!codigo) return texto;
  const exato = new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w/?-])", "g");
  return texto.replace(exato, `${url}?w=${codigo}`);
}

export interface Compra { pedidoId: string; total: number; status: string; em: Date }

/** Pedido feito por quem está nesta conversa, desde que ela começou. */
export async function buscarCompra(conversationId: string): Promise<Compra | null> {
  const c = await prisma.waConversation.findUnique({
    where: { id: conversationId },
    select: { tenantId: true, phone: true, createdAt: true, clientId: true, compraPedidoId: true },
  });
  if (!c) return null;
  const alvo = new Set(variantesTelefone(c.phone));
  const clientes = await prisma.user.findMany({
    where: { tenantId: c.tenantId, role: "CLIENTE" },
    select: { id: true, phone: true, decisorPhone: true, financeiroPhone: true },
  });
  const ids = clientes
    .filter((u) => u.id === c.clientId || [u.phone, u.decisorPhone, u.financeiroPhone].some((p) => p && alvo.has(formatPhone(p))))
    .map((u) => u.id);
  const pedido = await prisma.order.findFirst({
    where: {
      tenantId: c.tenantId,
      status: VALE,
      OR: [
        ...(c.compraPedidoId ? [{ id: c.compraPedidoId }] : []),
        ...(ids.length ? [{ clientId: { in: ids }, createdAt: { gte: c.createdAt } }] : []),
        { id: "-" },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, status: true, createdAt: true, items: { select: { quantity: true, unitPrice: true } } },
  });
  if (!pedido) return null;
  return {
    pedidoId: pedido.id, status: pedido.status, em: pedido.createdAt,
    total: Math.round(pedido.items.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0) * 100) / 100,
  };
}

/** Marca a compra na conversa (uma vez) e leva o lead para "Venda feita". */
export async function registrarCompra(conversationId: string, compra: Compra): Promise<boolean> {
  const r = await prisma.waConversation.updateMany({
    where: { id: conversationId, compraEm: null },
    data: { compraEm: compra.em, compraPedidoId: compra.pedidoId },
  });
  if (r.count === 0) return false;
  await moverNoFunil(conversationId, [{ acao: "venda", valor: compra.total }]);
  return true;
}

/** Pedido feito pelo link que a Ana mandou. */
export async function compraPeloLink(tenantId: string, codigo: string, compra: Compra): Promise<void> {
  try {
    const c = await prisma.waConversation.findFirst({ where: { tenantId, lojaCodigo: codigo }, select: { id: true } });
    if (c) await registrarCompra(c.id, compra);
  } catch (err) {
    console.error("[ANA] compra pelo link não registrada", { pedido: compra.pedidoId, err });
  }
}
