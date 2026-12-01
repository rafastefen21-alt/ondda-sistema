/**
 * Núcleo da Ana: monta a conversa, chama o Claude com as ferramentas e
 * devolve o que foi dito/feito. Não fala com o WhatsApp diretamente — as
 * ações chegam por `acoes`, o que permite usar o mesmo código no simulador
 * (sem enviar nada) e no atendimento real (lib/ia/ana-whatsapp.ts).
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { anaSystemPrompt } from "@/lib/ia/ana-prompt";

export const ANA_MODELO = "claude-opus-5-5";

export interface DadosAmostra {
  estabelecimento: string;
  tipoNegocio: string;
  responsavel: string;
  endereco: string;
  cidade: string;
  produtos: string[];
  observacoes?: string;
}

/** Efeitos colaterais que a Ana pode disparar. Cada um devolve o texto do resultado para o modelo. */
export interface AnaAcoes {
  enviarTexto(baloes: string[]): Promise<void>;
  enviarCatalogo(): Promise<string>;
  enviarTabela(): Promise<string>;
  registrarAmostra(dados: DadosAmostra): Promise<string>;
  chamarAtendente(motivo: string): Promise<string>;
}

export interface ResultadoAna {
  baloes: string[];
  ferramentas: string[];
  stopReason: string | null;
  recusou: boolean;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** Divide o texto da Ana em balões (blocos separados por linha em branco), no máximo 4. */
export function dividirEmBaloes(texto: string): string[] {
  const partes = texto
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\*\*(.+?)\*\*/g, "$1").trim())
    .filter(Boolean);
  if (partes.length <= 4) return partes;
  return [...partes.slice(0, 3), partes.slice(3).join("\n")];
}

/** Link da loja online que a Ana manda para o cliente pedir. */
export function lojaUrl(slug: string): string {
  return `https://ondda-sistema.vercel.app/loja/${slug}`;
}

let cliente: Anthropic | null = null;
function anthropic(): Anthropic {
  if (!cliente) cliente = new Anthropic(); // ANTHROPIC_API_KEY do ambiente
  return cliente;
}

/**
 * Escreve o follow-up de quem não comprou. Devolve null quando a Ana acha que
 * não deve mandar. Não tem ferramentas: só escreve uma mensagem curta.
 */
export async function escreverFollowUp(opts: {
  nome: string; empresa: string; lojaUrl: string; precosCaixa: string; nomePerfil: string | null;
  historico: Anthropic.Beta.BetaMessageParam[];
}): Promise<string | null> {
  if (!opts.historico.length) return null;
  const r = await anthropic().beta.messages.create({
    model: ANA_MODELO,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: [{ type: "text", text: anaSystemPrompt(opts.nome, opts.empresa, opts.lojaUrl, opts.precosCaixa) }],
    messages: [...opts.historico, {
      role: "user",
      content:
        "[Nota interna do sistema, não é mensagem do cliente] Passou quase um dia e esta pessoa não fez pedido na loja. " +
        "Escreva UMA mensagem de retomada, com no máximo duas frases curtas, ligada ao que ela queria nesta conversa. " +
        "Se ela demonstrou vontade de comprar, inclua o link da loja. Sem cobrança, sem pressão, sem inventar desconto, " +
        "prazo ou estoque, sem dizer que o sistema avisou. " +
        `Nome no perfil: ${opts.nomePerfil ?? "não informado"} (use só se parecer nome de pessoa). ` +
        "Responda exatamente NAO_ENVIAR, e nada mais, se: ela recusou, disse que não tem interesse ou pediu para parar; " +
        "encerrou a conversa sem intenção de compra; fica fora de São Paulo; não quer chegar ao pedido mínimo; " +
        "está oferecendo serviço, vaga ou tratando de outro assunto; reclamou de algo; ou mandou só mensagem de corrente ou saudação.",
    }],
  });
  if (r.stop_reason !== "end_turn") return null;
  const texto = r.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text).join("\n").replace(/\*\*(.+?)\*\*/g, "$1").trim();
  if (!texto || texto.length > 500 || /NAO_ENVIAR|nota interna|\[/i.test(texto)) return null;
  return texto;
}

export async function responderComoAna(opts: {
  nome: string;
  empresa: string;
  lojaUrl: string;
  precosCaixa: string;
  /** Histórico em ordem cronológica, já no formato da API (user = cliente, assistant = Ana/equipe). */
  historico: Anthropic.Beta.BetaMessageParam[];
  /** Contexto variável do atendimento (data, nome do contato, origem do anúncio...). */
  contexto: string;
  acoes: AnaAcoes;
}): Promise<ResultadoAna> {
  const { acoes } = opts;
  const ferramentas: string[] = [];

  const tools = [
    betaZodTool({
      name: "enviar_catalogo",
      description:
        "Envia o catálogo de produtos da Casa do Pão em PDF para o cliente no WhatsApp. Use no começo da conversa, junto com uma frase curta, ou quando o cliente pedir o catálogo.",
      inputSchema: z.object({}),
      run: async () => {
        ferramentas.push("enviar_catalogo");
        return acoes.enviarCatalogo();
      },
    }),
    betaZodTool({
      name: "enviar_tabela_precos",
      description:
        "Envia a tabela de produtos em PDF (peso, tamanho, unidades por caixa e validade; SEM valores). Use quando o cliente perguntar preço, valor, tabela ou condições. Depois de enviar, mande o link da loja online, onde ele consulta os valores.",
      inputSchema: z.object({}),
      run: async () => {
        ferramentas.push("enviar_tabela_precos");
        return acoes.enviarTabela();
      },
    }),
    betaZodTool({
      name: "registrar_pedido_amostra",
      description:
        "Registra o pedido de amostra grátis para a equipe agendar a entrega. Só use depois de confirmar que o estabelecimento fica em São Paulo (capital ou Grande SP) e de ter todos os dados.",
      inputSchema: z.object({
        estabelecimento: z.string().describe("Nome do estabelecimento"),
        tipoNegocio: z.string().describe("Ex.: hamburgueria, lanchonete, restaurante, mercado"),
        responsavel: z.string().describe("Nome de quem vai receber a amostra"),
        endereco: z.string().describe("Endereço completo com número, bairro e CEP se houver"),
        cidade: z.string().describe("Cidade (deve ser São Paulo ou Grande SP)"),
        produtos: z.array(z.string()).min(1).max(5).describe("Pães que o cliente quer provar"),
        observacoes: z.string().optional().describe("Melhor dia/horário ou outra observação"),
      }),
      run: async (dados) => {
        ferramentas.push("registrar_pedido_amostra");
        return acoes.registrarAmostra(dados);
      },
    }),
    betaZodTool({
      name: "chamar_atendente",
      description:
        "Passa a conversa para a equipe humana e a Ana para de responder este contato. Use quando o cliente pedir uma pessoa, tiver problema para pedir na loja online, reclamar, tratar de assunto fora de pães/amostras, ou quando você não souber responder.",
      inputSchema: z.object({
        motivo: z.string().describe("Resumo curto do motivo para a equipe"),
      }),
      run: async ({ motivo }) => {
        ferramentas.push("chamar_atendente");
        return acoes.chamarAtendente(motivo);
      },
    }),
  ];

  const runner = anthropic().beta.messages.toolRunner({
    model: ANA_MODELO,
    max_tokens: 16000,
    // Se o modelo recusar por política, a API reexecuta no modelo indicado para o caso.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    // Conversa de atendimento: esforço baixo responde rápido e basta para o roteiro.
    output_config: { effort: "low" },
    // Cache automático do prefixo (instruções + ferramentas + histórico já visto).
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: anaSystemPrompt(opts.nome, opts.empresa, opts.lojaUrl, opts.precosCaixa) }],
    tools,
    messages: [...opts.historico, { role: "system", content: opts.contexto }],
    max_iterations: 6,
  });

  const baloes: string[] = [];
  let ultima: Anthropic.Beta.BetaMessage | null = null;
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  for await (const message of runner) {
    ultima = message;
    usage.input += message.usage.input_tokens ?? 0;
    usage.output += message.usage.output_tokens ?? 0;
    usage.cacheRead += message.usage.cache_read_input_tokens ?? 0;
    usage.cacheWrite += message.usage.cache_creation_input_tokens ?? 0;
    if (message.stop_reason === "refusal") break;

    // Texto desta etapa sai ANTES de as ferramentas rodarem (o runner executa
    // as ferramentas quando o laço avança), mantendo a ordem natural.
    const texto = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n\n")
      .trim();
    if (texto) {
      const partes = dividirEmBaloes(texto);
      baloes.push(...partes);
      await acoes.enviarTexto(partes);
    }
  }

  return {
    baloes,
    ferramentas,
    stopReason: ultima?.stop_reason ?? null,
    recusou: ultima?.stop_reason === "refusal",
    usage,
  };
}
