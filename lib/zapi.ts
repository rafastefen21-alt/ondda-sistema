/**
 * WhatsApp via Datafy API — https://app.datafyapi.com.br/docs
 *
 * A Datafy é um "drop-in" da API oficial do WhatsApp (Meta Cloud API):
 *   base  https://cloud.datafyapi.com.br/v1/
 *   auth  Authorization: Bearer sk_live_xxx   (sempre no header)
 *
 * As funções/nomes são mantidos (zapiSendText, etc.) para não quebrar os
 * pontos que já disparam WhatsApp. A config reaproveita os campos do tenant:
 *   instanceId → Phone Number ID (ID do número no painel Datafy)
 *   token      → token da Datafy (sk_live_...)
 */

const DATAFY_BASE = "https://cloud.datafyapi.com.br/v1";

export interface ZApiConfig {
  /** Phone Number ID do número no painel Datafy. */
  instanceId: string;
  /** Token da Datafy (sk_live_...). */
  token: string;
}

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
 * Testa se o número Datafy está acessível (consulta os dados do número).
 * Retorna { connected: true } se a API responder OK.
 */
export async function zapiTestConnection(cfg: ZApiConfig): Promise<{ connected: boolean; status?: string }> {
  if (!cfg.instanceId || !cfg.token) {
    throw new Error("Configure o Phone Number ID e o Token da Datafy.");
  }
  const res = await fetch(`${DATAFY_BASE}/${encodeURIComponent(cfg.instanceId)}`, {
    method: "GET",
    headers: authHeaders(cfg),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Datafy status ${res.status}: ${text.slice(0, 200)}`);
  }

  const data = await res.json().catch(() => ({}));
  // Na Cloud API não há "connected" — se respondeu OK com os dados do número, está ativo.
  const numero = data?.display_phone_number ?? data?.verified_name ?? undefined;
  return { connected: true, status: numero };
}

/**
 * Envia uma mensagem de texto para um número via Datafy (Meta Cloud API).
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
    return { phone, success: false, error: "WhatsApp (Datafy) não configurado" };
  }

  try {
    const res = await fetch(`${DATAFY_BASE}/${encodeURIComponent(cfg.instanceId)}/messages`, {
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
    return { phone, success: false, error: "WhatsApp (Datafy) não configurado" };
  }
  if (!template.name) {
    return { phone, success: false, error: "Nome do modelo não informado" };
  }

  try {
    const res = await fetch(`${DATAFY_BASE}/${encodeURIComponent(cfg.instanceId)}/messages`, {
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
  if (!cfg.instanceId || !cfg.token) return { phone, success: false, error: "WhatsApp (Datafy) não configurado" };
  try {
    const res = await fetch(`${DATAFY_BASE}/${encodeURIComponent(cfg.instanceId)}/messages`, {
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
    await fetch(`${DATAFY_BASE}/${encodeURIComponent(cfg.instanceId)}/messages`, {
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
