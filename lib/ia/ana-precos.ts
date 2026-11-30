/**
 * Preços que a Ana informa: sempre por CAIXA e sempre os da loja online, lidos
 * do cadastro. Assim ela nunca diz um valor diferente do que a pessoa vai ver.
 */
import { prisma } from "@/lib/prisma";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " ");

/** "Caixa c/30  un" → "caixa com 30 unidades". */
export function descreverCaixa(label: string): string {
  const n = label.match(/\d+/)?.[0];
  return n ? `caixa com ${n} unidades` : "caixa";
}

/** Uma linha por produto. Produto sem preço de caixa fica de fora: não é vendido na loja. */
export function montarPrecos(produtos: { name: string; priceCaixa: unknown; labelCaixa: string | null }[]): string {
  return produtos
    .filter((p) => p.labelCaixa && Number(p.priceCaixa) > 0)
    .map((p) => `${p.name.trim().replace(/\s+/g, " ")}: ${descreverCaixa(p.labelCaixa!)}, ${brl(Number(p.priceCaixa))}`)
    .sort((a, b) => a.localeCompare(b, "pt-BR"))
    .join("\n");
}

export async function precosPorCaixa(tenantId: string): Promise<string> {
  const produtos = await prisma.product.findMany({
    where: { tenantId, active: true },
    select: { name: true, priceCaixa: true, labelCaixa: true },
  });
  return montarPrecos(produtos);
}
