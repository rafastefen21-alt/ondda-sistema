import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { compraPeloLink } from "@/lib/ia/ana-compra";
import { estaEsgotado } from "@/lib/stock";

const itemSchema = z.object({
  productId: z.string(),
  quantity: z.number().positive(),
  tier: z.enum(["unidade", "pacote", "caixa"]).optional().default("unidade"),
});

const novoSchema = z.object({
  type:        z.literal("novo"),
  name:        z.string().min(1),
  email:       z.string().email(),
  password:    z.string().min(6),
  phone:       z.string().optional(),
  cnpj:        z.string().optional(),
  notes:       z.string().optional(),
  // Endereço
  cep:         z.string().optional(),
  logradouro:  z.string().optional(),
  numero:      z.string().optional(),
  complemento: z.string().optional(),
  bairro:      z.string().optional(),
  city:        z.string().optional(),
  state:       z.string().optional(),
  w:           z.string().regex(/^[0-9a-f]{16}$/).optional().catch(undefined), // link da Ana
  entrega:     z.enum(["entrega", "retirada"]).optional().default("entrega"),
  // Itens opcionais: cliente pode só se cadastrar sem fazer pedido
  items: z.array(itemSchema).default([]),
});

const PAYMENT_METHODS = ["PIX", "BOLETO", "CARTAO_CREDITO", "DINHEIRO", "TRANSFERENCIA"] as const;

const existenteSchema = z.object({
  type: z.literal("existente"),
  email: z.string().email(),
  password: z.string().min(1),
  notes: z.string().optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  w: z.string().regex(/^[0-9a-f]{16}$/).optional().catch(undefined),
  entrega: z.enum(["entrega", "retirada"]).optional().default("entrega"),
  items: z.array(itemSchema).min(1),
});

const bodySchema = z.discriminatedUnion("type", [novoSchema, existenteSchema]);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;

  // Find tenant by slug
  const tenant = await prisma.tenant.findUnique({
    where: { slug, active: true },
  });

  if (!tenant) {
    return NextResponse.json({ error: "Distribuidora não encontrada." }, { status: 404 });
  }

  const body = await req.json();
  const parsed = bodySchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }

  const data = parsed.data;

  if (data.entrega === "retirada" && !tenant.lojaPermiteRetirada) {
    return NextResponse.json({ error: "Esta loja não oferece retirada. Escolha a entrega." }, { status: 400 });
  }
  // Retirada na fábrica: sem valor mínimo, basta 1 caixa (qualquer item). O mínimo vale para entrega.
  const valeMinimo = data.entrega !== "retirada";

  // Se não há itens no carrinho (cadastro sem pedido), pular validação de produtos
  if (data.items.length === 0 && data.type === "existente") {
    return NextResponse.json({ error: "Selecione ao menos um produto." }, { status: 400 });
  }

  // Validate all products belong to this tenant
  const productIds = data.items.map((i) => i.productId);
  const products = data.items.length === 0 ? [] : await prisma.product.findMany({
    where: { id: { in: productIds }, tenantId: tenant.id, active: true },
    select: {
      id: true, name: true, price: true, pricePacote: true, priceCaixa: true,
      labelPacote: true, labelCaixa: true, unit: true,
      stockItem: { select: { quantity: true } },
    },
  });

  if (productIds.length > 0 && products.length !== productIds.length) {
    return NextResponse.json({ error: "Produto inválido no carrinho." }, { status: 400 });
  }

  // Produto com estoque zerado não pode ser pedido (antes de criar conta ou pedido).
  const esgotados = products.filter((p) => estaEsgotado(p.stockItem)).map((p) => p.name.trim());
  if (esgotados.length > 0) {
    const lista = esgotados.join(", ");
    return NextResponse.json(
      { error: `${esgotados.length > 1 ? "Estes produtos estão esgotados" : "Este produto está esgotado"} no momento: ${lista}. Tire do carrinho para continuar.` },
      { status: 409 },
    );
  }

  const productMap = new Map(products.map((p) => [p.id, p]));

  let clientId: string;

  if (data.type === "novo") {
    const emailNorm = data.email.toLowerCase().trim();

    // Mínimo antes de criar a conta: recusar depois deixaria um cadastro órfão e
    // a nova tentativa cairia em "email já cadastrado". Conta nova não tem preço especial.
    const minimoLoja = tenant.lojaPedidoMinimo ? Number(tenant.lojaPedidoMinimo) : 0;
    if (valeMinimo && data.items.length > 0 && minimoLoja > 0) {
      const total = data.items.reduce((soma, item) => {
        const p = productMap.get(item.productId)!;
        const preco = p.priceCaixa && p.labelCaixa ? p.priceCaixa
          : p.pricePacote && p.labelPacote ? p.pricePacote : p.price;
        return soma + Number(preco) * item.quantity;
      }, 0);
      if (total < minimoLoja) {
        const fmt = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
        return NextResponse.json(
          { error: `O pedido mínimo desta loja é de ${fmt(minimoLoja)}. Seu total é ${fmt(total)} — adicione mais ${fmt(minimoLoja - total)}.` },
          { status: 400 },
        );
      }
    }

    // Check if email already exists
    const existing = await prisma.user.findUnique({ where: { email: emailNorm } });
    if (existing) {
      return NextResponse.json(
        { error: "Email já cadastrado. Use a opção 'Já tenho conta'." },
        { status: 409 }
      );
    }

    const documento = (data.cnpj ?? "").replace(/\D/g, "");
    const ehCpf = documento.length === 11;
    const passwordHash = await bcrypt.hash(data.password, 10);
    const newUser = await prisma.user.create({
      data: {
        tenantId:    tenant.id,
        name:        data.name,
        email:       emailNorm,
        password:    passwordHash,
        phone:       data.phone       || null,
        cnpj:        ehCpf ? null : (data.cnpj || null),
        cpf:         ehCpf ? documento : null,
        cep:         data.cep         || null,
        logradouro:  data.logradouro  || null,
        numero:      data.numero      || null,
        complemento: data.complemento || null,
        bairro:      data.bairro      || null,
        city:        data.city        || null,
        state:       data.state       || null,
        role:   "CLIENTE",
        active: !tenant.lojaExigeAprovacao, // loja aberta: já entra liberado
      },
    });
    clientId = newUser.id;

    // Cadastro sem itens: só criou a conta, sem pedido
    if (data.items.length === 0) {
      return NextResponse.json({ orderId: null }, { status: 201 });
    }
  } else {
    // Existing user — verify credentials
    const user = await prisma.user.findFirst({
      where: { email: data.email.toLowerCase().trim(), tenantId: tenant.id, role: "CLIENTE" },
    });

    if (!user || !user.password) {
      return NextResponse.json({ error: "Email ou senha inválidos." }, { status: 401 });
    }

    const match = await bcrypt.compare(data.password, user.password);
    if (!match) {
      return NextResponse.json({ error: "Email ou senha inválidos." }, { status: 401 });
    }

    if (!user.active) {
      return NextResponse.json(
        {
          error: tenant.lojaExigeAprovacao
            ? "Sua conta ainda está aguardando aprovação da distribuidora. Entraremos em contato em breve."
            : "Sua conta está bloqueada. Fale com a gente pelo WhatsApp.",
        },
        { status: 403 },
      );
    }

    clientId = user.id;
  }

  // Busca preços personalizados do cliente (se existirem)
  const customPriceRows = await prisma.clientProductPrice.findMany({
    where: { clientId, tenantId: tenant.id },
    select: { productId: true, price: true, pricePacote: true, priceCaixa: true },
  });
  const customPriceMap = new Map(customPriceRows.map((c) => [c.productId, c]));

  // Resolve o item com o MESMO tier que a loja oferece (caixa > pacote > unidade),
  // aplicando preço customizado. IGNORA o tier enviado pelo cliente — assim não é
  // possível comprar a preço de um tier inferior (ex.: unidade) quando a loja
  // vende por caixa.
  const resolverItem = (item: typeof data.items[number]): { unitPrice: number; tierLabel: string | null } => {
    const p = productMap.get(item.productId)!;
    const custom = customPriceMap.get(item.productId);
    if (p.priceCaixa && p.labelCaixa) {
      return { unitPrice: Number(custom?.priceCaixa ?? p.priceCaixa), tierLabel: p.labelCaixa };
    }
    if (p.pricePacote && p.labelPacote) {
      return { unitPrice: Number(custom?.pricePacote ?? p.pricePacote), tierLabel: p.labelPacote };
    }
    return { unitPrice: Number(custom?.price ?? p.price), tierLabel: null };
  };

  // ── Valor mínimo do pedido (validação no servidor) ──────────────────────────
  if (valeMinimo && data.items.length > 0) {
    const total = data.items.reduce((s, item) => s + resolverItem(item).unitPrice * item.quantity, 0);
    const minimo = tenant.lojaPedidoMinimo ? Number(tenant.lojaPedidoMinimo) : 0;
    if (minimo > 0 && total < minimo) {
      const fmt = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      return NextResponse.json(
        { error: `O pedido mínimo desta loja é de ${fmt(minimo)}. Seu total é ${fmt(total)} — adicione mais ${fmt(minimo - total)}.` },
        { status: 400 },
      );
    }
  }

  // Build notes (append CNPJ if provided)
  const cnpjLine = data.type === "novo" && data.cnpj
    ? `${data.cnpj.replace(/\D/g, "").length === 11 ? "CPF" : "CNPJ"}: ${data.cnpj}` : null;
  const retiradaLine = data.entrega === "retirada" ? "RETIRADA NA FÁBRICA" : null;
  const notesText = [retiradaLine, cnpjLine, data.notes].filter(Boolean).join("\n") || null;

  // Create the order
  const order = await prisma.order.create({
    data: {
      tenantId: tenant.id,
      clientId,
      status: "PENDENTE_APROVACAO",
      notes: notesText,
      deliveryAddress: data.entrega === "retirada" ? "Retirada na fábrica" : null,
      paymentMethod: data.type === "existente" ? (data.paymentMethod ?? null) : null,
      items: {
        create: data.items.map((item) => {
          const { unitPrice, tierLabel } = resolverItem(item);
          return {
            productId: item.productId,
            quantity:  item.quantity,
            unitPrice,
            notes: tierLabel,
          };
        }),
      },
    },
  });

  // Pedido feito pelo link que a Ana mandou: liga à conversa e marca a venda.
  if (data.w) {
    const codigo = data.w;
    const total = data.items.reduce((s, item) => s + resolverItem(item).unitPrice * item.quantity, 0);
    after(() => compraPeloLink(tenant.id, codigo, {
      pedidoId: order.id, total: Math.round(total * 100) / 100, status: order.status, em: order.createdAt,
    }));
  }

  return NextResponse.json({ orderId: order.id }, { status: 201 });
}
