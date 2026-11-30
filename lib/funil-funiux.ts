/**
 * Espelha o andamento da Ana no Funil do CRM da FUNIUX (função leads-api).
 *
 * `apenasDe` diz de onde o lead pode sair: o sistema só anda para a frente e
 * nunca desfaz o que a equipe moveu à mão. Tudo aqui é best-effort — se a FUNIUX
 * estiver fora, o atendimento segue normalmente.
 */
import { prisma } from "@/lib/prisma";

const PRIMEIRA = "*primeira*";
const ETAPA = {
  atendendo: "Ana atendendo",
  link: "Link enviado",
  followup: "Follow-up enviado",
  amostra: "Amostra solicitada",
  precisa: "Precisa da equipe",
  equipe: "Equipe atendendo",
  venda: "Venda feita",
  perdido: "Perdido",
} as const;

export type AcaoFunil = "atendendo" | "link" | "followup" | "amostra" | "precisa" | "equipe" | "venda";

const APENAS_DE: Record<AcaoFunil, string[]> = {
  atendendo: [PRIMEIRA],
  link: [PRIMEIRA, ETAPA.atendendo, ETAPA.followup],
  followup: [PRIMEIRA, ETAPA.atendendo, ETAPA.link],
  amostra: [PRIMEIRA, ETAPA.atendendo, ETAPA.link, ETAPA.followup],
  // Amostra fica na etapa dela; a transferência vira tarefa para a equipe.
  precisa: [PRIMEIRA, ETAPA.atendendo, ETAPA.link, ETAPA.followup],
  equipe: [PRIMEIRA, ETAPA.atendendo, ETAPA.link, ETAPA.followup, ETAPA.precisa],
  venda: [PRIMEIRA, ETAPA.atendendo, ETAPA.link, ETAPA.followup, ETAPA.amostra, ETAPA.precisa, ETAPA.equipe, ETAPA.perdido],
};

export interface PassoFunil {
  acao: AcaoFunil;
  valor?: number;
  tarefa?: { titulo: string; descricao?: string };
}

/** Corpo do POST /leads-api/mover. */
export function corpoMover(phone: string, nome: string | null, p: PassoFunil) {
  return {
    telefone: phone,
    etapa: ETAPA[p.acao],
    apenas_de: APENAS_DE[p.acao],
    // A equipe conversa com todo mundo: só o atendimento da Ana e a venda criam lead.
    criar: p.acao !== "equipe",
    nome: nome ?? undefined,
    valor: p.valor,
    tarefa: p.tarefa,
  };
}

/** Executa os passos em ordem. Nunca lança; devolve quantos a FUNIUX aceitou. */
export async function moverNoFunil(conversationId: string, passos: PassoFunil[]): Promise<number> {
  if (!passos.length) return 0;
  let aceitos = 0;
  try {
    const c = await prisma.waConversation.findUnique({
      where: { id: conversationId },
      select: { phone: true, contactName: true, tenant: { select: { zapiToken: true, waApiBase: true } } },
    });
    const base = (c?.tenant.waApiBase ?? "").replace(/\/+$/, "");
    if (!c?.tenant.zapiToken || !base.endsWith("/wa-api")) return 0; // só conexão FUNIUX
    const url = base.replace(/\/wa-api$/, "/leads-api/mover");

    // Passo com tarefa é o aviso da equipe: ganha uma segunda tentativa (a tarefa não duplica).
    const fila = passos.map((p) => ({ p, restam: p.tarefa ? 1 : 0 }));
    while (fila.length) {
      const item = fila[0];
      const { p } = item;
      let repetir = false;
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${c.tenant.zapiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(corpoMover(c.phone, c.contactName, p)),
          signal: AbortSignal.timeout(6000),
        });
        if (r.ok) aceitos++;
        else if (item.restam > 0 && r.status >= 500) repetir = true;
        // 404 em "equipe" é o normal: contato que não é lead.
        else if (!(p.acao === "equipe" && r.status === 404)) {
          console.error("[FUNIL] FUNIUX recusou", { conversationId, acao: p.acao, status: r.status });
        }
        await r.body?.cancel();
      } catch (err) {
        if (item.restam > 0) repetir = true;
        console.error("[FUNIL] falha ao mover", { conversationId, acao: p.acao, erro: (err as Error).message, repetir });
      }
      if (repetir) item.restam--;
      else fila.shift();
    }
  } catch (err) {
    console.error("[FUNIL] erro inesperado", { conversationId, err });
  }
  return aceitos;
}
