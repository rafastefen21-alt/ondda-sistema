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
   * "leads": responde só quem NÃO é cliente cadastrado (novos contatos, anúncios).
   * "todos": responde qualquer conversa.
   */
  publico: "leads" | "todos";
  /** Depois que alguém da equipe responde pelo CRM, a Ana fica em silêncio por este tempo. */
  pausaAposHumanoHoras: number;
  /** Espera mínima (segundos) após a última mensagem do cliente antes de responder. */
  esperaSegundos: number;
  catalogoUrl: string;
  tabelaUrl: string;
}

export const DEFAULT_IA_ATENDIMENTO: IaAtendimentoConfig = {
  ativo: false,
  nome: "Ana",
  publico: "leads",
  pausaAposHumanoHoras: 12,
  esperaSegundos: 4,
  catalogoUrl: "",
  tabelaUrl: "",
};

export function mergeIaAtendimento(saved: unknown): IaAtendimentoConfig {
  const s = (saved && typeof saved === "object" ? saved : {}) as Partial<IaAtendimentoConfig>;
  const c = { ...DEFAULT_IA_ATENDIMENTO, ...s };
  c.nome = (c.nome || "Ana").trim().slice(0, 30) || "Ana";
  c.publico = c.publico === "todos" ? "todos" : "leads";
  c.pausaAposHumanoHoras = Math.min(168, Math.max(0, Number(c.pausaAposHumanoHoras) || 0));
  // Nunca menos de 3 s: o cliente costuma mandar várias mensagens seguidas.
  c.esperaSegundos = Math.min(20, Math.max(3, Number(c.esperaSegundos) || 4));
  c.catalogoUrl = String(c.catalogoUrl ?? "").trim();
  c.tabelaUrl = String(c.tabelaUrl ?? "").trim();
  c.ativo = !!c.ativo;
  return c;
}
