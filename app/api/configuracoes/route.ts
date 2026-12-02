import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/app/generated/prisma/client";
import { z } from "zod";
import { mergeIaAtendimento } from "@/lib/ia/ana-config";

const schema = z.object({
  // Loja customization
  lojaCorPrimaria:  z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  lojaBannerUrl:    z.string().url().optional().or(z.literal("")),
  lojaLogoUrl:      z.string().url().optional().or(z.literal("")),
  lojaDescricao:    z.string().max(200).optional(),
  lojaPedidoMinimo: z.number().min(0).optional().nullable(),
  lojaExigeAprovacao: z.boolean().optional(),
  lojaPermiteRetirada: z.boolean().optional(),
  // Integrações
  mpPublicKey:     z.string().optional().nullable(),
  mpAccessToken:   z.string().optional().nullable(),
  focusNfeToken:   z.string().optional().nullable(),
  nfeAmbiente:     z.enum(["homologacao", "producao"]).optional(),
  // Dados fiscais
  cnpj:             z.string().optional().nullable(),
  ie:               z.string().optional().nullable(),
  im:               z.string().optional().nullable(),
  cnae:             z.string().optional().nullable(),
  regimeTributario: z.string().optional().nullable(),
  cep:              z.string().optional().nullable(),
  logradouro:       z.string().optional().nullable(),
  numero:           z.string().optional().nullable(),
  complemento:      z.string().optional().nullable(),
  bairro:           z.string().optional().nullable(),
  city:             z.string().optional().nullable(),
  state:            z.string().optional().nullable(),
  codigoCidade:     z.string().optional().nullable(),
  phone:            z.string().optional().nullable(),
  emailRemetente:   z.string().max(200).optional().nullable(),
  // Z-API (WhatsApp)
  zapiInstanceId:   z.string().optional().nullable(),
  zapiToken:        z.string().optional().nullable(),
  datafyWebhookSecret: z.string().optional().nullable(),
  waApiBase:        z.string().url().optional().nullable().or(z.literal("")),
  waWabaId:         z.string().regex(/^\d*$/).optional().nullable(),
  // Itaú — API de Cobrança
  itauClientId:     z.string().optional().nullable(),
  itauClientSecret: z.string().optional().nullable(),
  itauCertificado:  z.string().optional().nullable(),
  itauChavePrivada: z.string().optional().nullable(),
  itauAgencia:      z.string().max(4).optional().nullable(),
  itauConta:        z.string().max(6).optional().nullable(),
  itauContaDac:     z.string().max(1).optional().nullable(),
  itauAmbiente:     z.enum(["Validacao", "Efetivacao"]).optional(),
  // Encargos do boleto (tetos usuais de mercado: multa 2–4%, juros 1% a.m.)
  itauMultaPct:     z.number().min(0).max(20).optional(),
  itauJurosMesPct:  z.number().min(0).max(10).optional(),
  itauDiasCarencia: z.number().int().min(1).max(30).optional(),
  // Notificações automáticas
  notificacoes:     z.record(z.string(), z.unknown()).optional().nullable(),
  // Atendente de IA no WhatsApp (Ana)
  iaAtendimento:    z.record(z.string(), z.unknown()).optional(),
});

/**
 * Normaliza a config da IA e carimba `ativadoEm` quando ela é ligada
 * (desligada → ligada). No modo "novos", só conversas iniciadas depois disso
 * são atendidas.
 */
async function iaComAtivacao(tenantId: string, recebido: unknown) {
  const nova = mergeIaAtendimento(recebido);
  const atual = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { iaAtendimento: true } });
  const antes = mergeIaAtendimento(atual?.iaAtendimento);
  if (!nova.ativo) nova.ativadoEm = antes.ativadoEm;
  else nova.ativadoEm = antes.ativo && antes.ativadoEm ? antes.ativadoEm : new Date().toISOString();
  if (!nova.followUpAtivo) nova.followUpDesde = undefined;
  else nova.followUpDesde = antes.followUpAtivo && antes.followUpDesde ? antes.followUpDesde : new Date().toISOString();
  return nova;
}

export async function PATCH(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.tenantId) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  if (!["TENANT_ADMIN", "SUPER_ADMIN"].includes(session.user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
  }

  const d = parsed.data;

  const tenant = await prisma.tenant.update({
    where: { id: session.user.tenantId },
    data: {
      // loja
      ...(d.lojaCorPrimaria  !== undefined ? { lojaCorPrimaria:  d.lojaCorPrimaria } : {}),
      ...(d.lojaBannerUrl    !== undefined ? { lojaBannerUrl:    d.lojaBannerUrl || null } : {}),
      ...(d.lojaLogoUrl      !== undefined ? { lojaLogoUrl:      d.lojaLogoUrl   || null } : {}),
      ...(d.lojaDescricao    !== undefined ? { lojaDescricao:    d.lojaDescricao } : {}),
      ...(d.lojaExigeAprovacao !== undefined ? { lojaExigeAprovacao: d.lojaExigeAprovacao } : {}),
      ...(d.lojaPermiteRetirada !== undefined ? { lojaPermiteRetirada: d.lojaPermiteRetirada } : {}),
      ...(d.lojaPedidoMinimo !== undefined ? { lojaPedidoMinimo: d.lojaPedidoMinimo ?? 0 } : {}),
      // integrações
      ...(d.mpPublicKey     !== undefined ? { mpPublicKey:     d.mpPublicKey   || null } : {}),
      ...(d.mpAccessToken   !== undefined ? { mpAccessToken:   d.mpAccessToken || null } : {}),
      ...(d.focusNfeToken   !== undefined ? { focusNfeToken:   d.focusNfeToken || null } : {}),
      ...(d.nfeAmbiente     !== undefined ? { nfeAmbiente:     d.nfeAmbiente } : {}),
      // dados fiscais
      ...(d.cnpj             !== undefined ? { cnpj:             d.cnpj             || null } : {}),
      ...(d.ie               !== undefined ? { ie:               d.ie               || null } : {}),
      ...(d.im               !== undefined ? { im:               d.im               || null } : {}),
      ...(d.cnae             !== undefined ? { cnae:             d.cnae             || null } : {}),
      ...(d.regimeTributario !== undefined ? { regimeTributario: d.regimeTributario || null } : {}),
      ...(d.cep              !== undefined ? { cep:              d.cep              || null } : {}),
      ...(d.logradouro       !== undefined ? { logradouro:       d.logradouro       || null } : {}),
      ...(d.numero           !== undefined ? { numero:           d.numero           || null } : {}),
      ...(d.complemento      !== undefined ? { complemento:      d.complemento      || null } : {}),
      ...(d.bairro           !== undefined ? { bairro:           d.bairro           || null } : {}),
      ...(d.city             !== undefined ? { city:             d.city             || null } : {}),
      ...(d.state            !== undefined ? { state:            d.state            || null } : {}),
      ...(d.codigoCidade     !== undefined ? { codigoCidade:     d.codigoCidade     || null } : {}),
      ...(d.phone            !== undefined ? { phone:            d.phone            || null } : {}),
      ...(d.emailRemetente   !== undefined ? { emailRemetente:   d.emailRemetente   || null } : {}),
      ...(d.zapiInstanceId   !== undefined ? { zapiInstanceId:   d.zapiInstanceId   || null } : {}),
      ...(d.zapiToken        !== undefined ? { zapiToken:        d.zapiToken        || null } : {}),
      ...(d.datafyWebhookSecret !== undefined ? { datafyWebhookSecret: d.datafyWebhookSecret || null } : {}),
      ...(d.waApiBase !== undefined ? { waApiBase: d.waApiBase || null } : {}),
      ...(d.waWabaId !== undefined ? { waWabaId: d.waWabaId || null } : {}),
      // Itaú
      ...(d.itauClientId     !== undefined ? { itauClientId:     d.itauClientId     || null } : {}),
      ...(d.itauClientSecret !== undefined ? { itauClientSecret: d.itauClientSecret || null } : {}),
      ...(d.itauCertificado  !== undefined ? { itauCertificado:  d.itauCertificado  || null } : {}),
      ...(d.itauChavePrivada !== undefined ? { itauChavePrivada: d.itauChavePrivada || null } : {}),
      ...(d.itauAgencia      !== undefined ? { itauAgencia:      d.itauAgencia      || null } : {}),
      ...(d.itauConta        !== undefined ? { itauConta:        d.itauConta        || null } : {}),
      ...(d.itauContaDac     !== undefined ? { itauContaDac:     d.itauContaDac     || null } : {}),
      ...(d.itauAmbiente     !== undefined ? { itauAmbiente:     d.itauAmbiente } : {}),
      ...(d.itauMultaPct     !== undefined ? { itauMultaPct:     d.itauMultaPct } : {}),
      ...(d.itauJurosMesPct  !== undefined ? { itauJurosMesPct:  d.itauJurosMesPct } : {}),
      ...(d.itauDiasCarencia !== undefined ? { itauDiasCarencia: d.itauDiasCarencia } : {}),
      ...(d.iaAtendimento !== undefined
        ? { iaAtendimento: (await iaComAtivacao(session.user.tenantId, d.iaAtendimento)) as unknown as Prisma.InputJsonValue }
        : {}),
      ...(d.notificacoes !== undefined
        ? { notificacoes: d.notificacoes != null ? (d.notificacoes as Prisma.InputJsonValue) : Prisma.DbNull }
        : {}),
    },
  });

  return NextResponse.json(tenant);
}
