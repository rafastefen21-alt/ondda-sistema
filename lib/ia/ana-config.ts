/**
 * Configuração do atendimento por IA no WhatsApp ("Ana").
 * Persistida como JSON em Tenant.iaAtendimento. Sem dependências de servidor:
 * usada também na tela de Configurações.
 */

export const ANA_AUTOR = "Ana (IA)";

export interface IaAtendimentoConfig {
  ativo: boolean;
  nome: string;
  /**
   * "novos": só números que nunca falaram com a empresa — primeira conversa
   *          começou depois que a IA foi ativada, não é cliente e não estava no CRM.
   * "leads": qualquer contato que NÃO é cliente cadastrado.
   * "todos": responde qualquer conversa.
   */
  publico: "novos" | "leads" | "todos";
  /** Quando a IA foi ativada (ISO). Conversas iniciadas antes disso não são "novas". */
  ativadoEm?: string;
  /** Espera mínima (segundos) após a última mensagem do cliente antes de responder. */
  esperaSegundos: number;
  catalogoUrl: string;
  tabelaUrl: string;
  /** Uma mensagem, de 20 a 23 h depois, para quem não comprou. */
  followUpAtivo: boolean;
  /** Quando o follow-up foi ligado (ISO). Conversas anteriores não recebem. */
  followUpDesde?: string;
}

export const DEFAULT_IA_ATENDIMENTO: IaAtendimentoConfig = {
  ativo: false,
  nome: "Ana",
  publico: "novos",
  esperaSegundos: 4,
  catalogoUrl: "",
  tabelaUrl: "",
  followUpAtivo: false,
};

export function mergeIaAtendimento(saved: unknown): IaAtendimentoConfig {
  const s = (saved && typeof saved === "object" ? saved : {}) as Partial<IaAtendimentoConfig>;
  const c = { ...DEFAULT_IA_ATENDIMENTO, ...s };
  c.nome = (c.nome || "Ana").trim().slice(0, 30) || "Ana";
  c.publico = c.publico === "todos" || c.publico === "leads" ? c.publico : "novos";
  c.ativadoEm = c.ativadoEm && !Number.isNaN(Date.parse(c.ativadoEm)) ? c.ativadoEm : undefined;
  // Campo antigo (pausa de N horas): hoje a Ana nunca volta depois que um humano fala.
  delete (c as { pausaAposHumanoHoras?: unknown }).pausaAposHumanoHoras;
  // Nunca menos de 3 s: o cliente costuma mandar várias mensagens seguidas.
  c.esperaSegundos = Math.min(20, Math.max(3, Number(c.esperaSegundos) || 4));
  c.catalogoUrl = String(c.catalogoUrl ?? "").trim();
  c.tabelaUrl = String(c.tabelaUrl ?? "").trim();
  c.ativo = !!c.ativo;
  c.followUpAtivo = !!c.followUpAtivo;
  c.followUpDesde = c.followUpDesde && !Number.isNaN(Date.parse(c.followUpDesde)) ? c.followUpDesde : undefined;
  return c;
}
