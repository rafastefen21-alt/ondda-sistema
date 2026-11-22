/**
 * WhatsApp via gateway compatível com a API oficial da Meta (Cloud API).
 *
 * Os corpos das requisições são os mesmos da Meta; muda só a base da URL e o
 * token (Authorization: Bearer sk_live_...). Provedores suportados:
 *   FUNIUX  https://slxzamfotpbmgsdgiodm.supabase.co/functions/v1/wa-api
 *   Datafy  https://cloud.datafyapi.com.br/v1   (padrão quando a base está vazia)
 *
 * As funções/nomes são mantidos (zapiSendText, etc.) para não quebrar os
 * pontos que já disparam WhatsApp. A config reaproveita os campos do tenant:
 *   instanceId → phone_number_id (ID do número)
 *   token      → sk_live_... do provedor
 *   baseUrl    → Tenant.waApiBase
 */

export const DATAFY_BASE = "https://cloud.datafyapi.com.br/v1";
export const FUNIUX_BASE = "https://slxzamfotpbmgsdgiodm.supabase.co/functions/v1/wa-api";

export interface ZApiConfig {
  /** phone_number_id do número. */
  instanceId: string;
  /** Token do provedor (sk_live_...). */
  token: string;
  /** Base da API (sem barra no fim). Vazio = Datafy. */
  baseUrl?: string | null;
}

/** Base da API sem barra final. */
export function waApiBase(cfg: { baseUrl?: string | null }): string {
  const b = (cfg.baseUrl ?? "").trim().replace(/\/+$/, "");
  return b || DATAFY_BASE;
}

/** Monta a config de WhatsApp a partir dos campos do tenant (null se faltar algo). */
export function waConfigDoTenant(t: {
  zapiInstanceId?: string | null; zapiToken?: string | null; waApiBase?: string | null;
}): ZApiConfig | null {
  if (!t.zapiInstanceId || !t.zapiToken) return null;
  return { instanceId: t.zapiInstanceId, token: t.zapiToken, baseUrl: t.waApiBase ?? null };
}

/** Campos do tenant necessários para enviar WhatsApp (para usar em `select`). */
export const WA_TENANT_SELECT = { zapiInstanceId: true, zapiToken: true, waApiBase: true } as const;

export interface SendTextResult {
  phone: string;
  success: boolean;
  error?: string;
  zapiMessageId?: string;
}

/** Formata número para o padrão do WhatsApp: apenas dígitos, com DDI do país. */
export function formatPhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = digits.slice(1);
  if (!digits.startsWith("55") && (digits.length === 10 || digits.length === 11)) {
    digits = "55" + digits;
  }
  return digits;
}

/** Valida se o número formatado parece válido (DDI + DDD + número). */
export function isValidPhone(formatted: string): boolean {
  return /^55\d{10,11}$/.test(formatted);
}

function authHeaders(cfg: ZApiConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${cfg.token}`,
  };
}

/**
 * Testa se o token e o número respondem no provedor.
 *  - Datafy: consulta os dados do número (GET /{phone_number_id}).
 *  - FUNIUX / outros: lista os modelos da conta (GET /{waba_id}/message_templates),
 *    que é a rota documentada pela FUNIUX para leitura.
 */
export async function zapiTestConnection(
  cfg: ZApiConfig,
  wabaId?: string | null,
): Promise<{ connected: boolean; status?: string }> {
  if (!cfg.instanceId || !cfg.token) {
    throw new Error("Configure o ID do número e o token do WhatsApp.");
  }
  const base = waApiBase(cfg);
  const usarModelos = base !== DATAFY_BASE && !!wabaId;
  const url = usarModelos
    ? `${base}/${encodeURIComponent(wabaId!)}/message_templates?fields=name,status&limit=100`
    : `${base}/${encodeURIComponent(cfg.instanceId)}`;
  const res = await fetch(url, { method: "GET", headers: authHeaders(cfg) });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const dica =
      res.status === 401 ? " (token ausente ou inválido)"
      : res.status === 403 ? " (o token não pertence a este número/conta)"
      : res.status === 409 ? " (conexão desconectada no provedor)"
      : res.status === 402 ? " (assinatura inativa no provedor)" : "";
    throw new Error(`WhatsApp API status ${res.status}${dica}: ${text.slice(0, 200)}`);
  }

  const data = await res.json().catch(() => ({}));
  if (usarModelos) {
    const lista: Array<{ status?: string }> = Array.isArray(data?.data) ? data.data : [];
    const aprovados = lista.filter((t) => t.status === "APPROVED").length;
    return { connected: true, status: `${lista.length} modelo(s) na conta, ${aprovados} aprovado(s)` };
  }
  // Na Cloud API não há "connected" — se respondeu OK com os dados do número, está ativo.
  const numero = data?.display_phone_number ?? data?.verified_name ?? undefined;
  return { connected: true, status: numero };
}

/**
 * Envia uma mensagem de texto (Meta Cloud API).
 */
export async function zapiSendText(
  cfg: ZApiConfig,
  phone: string,
  message: string,
): Promise<SendTextResult> {
  const formatted = formatPhone(phone);

  if (!isValidPhone(formatted)) {
    return { phone, success: false, error: "Número de telefone inválido" };
  }
  if (!cfg.instanceId || !cfg.token) {
    return { phone, success: false, error: "WhatsApp não configurado" };
  }

  try {
    const res = await fetch(`${waApiBase(cfg)}/${encodeURIComponent(cfg.instanceId)}/messages`, {
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formatted,
        type: "text",
        text: { preview_url: false, body: message },
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      // Meta Cloud API retorna { error: { message, ... } }
      const msg = data?.error?.message ?? data?.message ?? `HTTP ${res.status}`;
      return { phone, success: false, error: msg };
    }

    return {
      phone,
      success: true,
      zapiMessageId: data?.messages?.[0]?.id ?? undefined,
    };
  } catch (err: unknown) {
    return {
      phone,
      success: false,
      error: err instanceof Error ? err.message : "Erro desconhecido",
    };
  }
}

/**
 * Envia uma mensagem de MODELO (template aprovado pela Meta).
 *
 * Fora da janela de 24h desde a última mensagem do cliente, a Meta só entrega
 * mensagens de modelo — texto livre é recusado. Por isso lembretes agendados
 * (vencimento de boleto etc.) precisam de um modelo aprovado.
 *
 * bodyParams: valores de {{1}}, {{2}}... do corpo, na ordem. Sem quebras de linha.
 */
export async function zapiSendTemplate(
  cfg: ZApiConfig,
  phone: string,
  template: { name: string; language?: string; bodyParams: string[] },
): Promise<SendTextResult> {
  const formatted = formatPhone(phone);

  if (!isValidPhone(formatted)) {
    return { phone, success: false, error: "Número de telefone inválido" };
  }
  if (!cfg.instanceId || !cfg.token) {
    return { phone, success: false, error: "WhatsApp não configurado" };
  }
  if (!template.name) {
    return { phone, success: false, error: "Nome do modelo não informado" };
  }

  try {
    const res = await fetch(`${waApiBase(cfg)}/${encodeURIComponent(cfg.instanceId)}/messages`, {
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formatted,
        type: "template",
        template: {
          name: template.name,
          language: { code: template.language || "pt_BR" },
          components: template.bodyParams.length
            ? [{
                type: "body",
                parameters: template.bodyParams.map((t) => ({
                  type: "text",
                  // A Meta rejeita parâmetros com quebra de linha ou 4+ espaços seguidos
                  text: t.replace(/\s*\n\s*/g, " ").replace(/ {4,}/g, "   ").trim(),
                })),
              }]
            : [],
        },
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message ?? data?.message ?? `HTTP ${res.status}`;
      return { phone, success: false, error: msg };
    }
    return { phone, success: true, zapiMessageId: data?.messages?.[0]?.id ?? undefined };
  } catch (err: unknown) {
    return { phone, success: false, error: err instanceof Error ? err.message : "Erro desconhecido" };
  }
}

/**
 * Envia um documento (PDF) por link público. Só funciona dentro da janela de
 * 24h desde a última mensagem do cliente.
 */
export async function zapiSendDocument(
  cfg: ZApiConfig,
  phone: string,
  doc: { link: string; filename: string; caption?: string },
): Promise<SendTextResult> {
  const formatted = formatPhone(phone);
  if (!isValidPhone(formatted)) return { phone, success: false, error: "Número de telefone inválido" };
  if (!cfg.instanceId || !cfg.token) return { phone, success: false, error: "WhatsApp não configurado" };
  try {
    const res = await fetch(`${waApiBase(cfg)}/${encodeURIComponent(cfg.instanceId)}/messages`, {
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formatted,
        type: "document",
        document: {
          link: doc.link,
          filename: doc.filename,
          ...(doc.caption ? { caption: doc.caption.slice(0, 1024) } : {}),
        },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { phone, success: false, error: data?.error?.message ?? data?.message ?? `HTTP ${res.status}` };
    }
    return { phone, success: true, zapiMessageId: data?.messages?.[0]?.id ?? undefined };
  } catch (err: unknown) {
    return { phone, success: false, error: err instanceof Error ? err.message : "Erro desconhecido" };
  }
}

/**
 * Marca a mensagem do cliente como lida e mostra "digitando..." (dura até a
 * próxima resposta ou 25 s). Best-effort: falha silenciosa.
 */
export async function zapiTyping(cfg: ZApiConfig, waMessageId: string): Promise<void> {
  if (!cfg.instanceId || !cfg.token || !waMessageId) return;
  try {
    await fetch(`${waApiBase(cfg)}/${encodeURIComponent(cfg.instanceId)}/messages`, {
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: waMessageId,
        typing_indicator: { type: "text" },
      }),
    });
  } catch {
    /* ignora */
  }
}

/** Substitui variáveis na mensagem: {nome}, {nomeFantasia}. */
export function renderMessage(
  template: string,
  vars: { nome?: string; nomeFantasia?: string },
): string {
  return template
    .replace(/\{nome\}/gi, vars.nome ?? "")
    .replace(/\{nomeFantasia\}/gi, vars.nomeFantasia ?? vars.nome ?? "");
}
