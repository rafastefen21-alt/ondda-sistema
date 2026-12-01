"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, CheckCircle, FileText, Loader2, RotateCcw, Send, AlertCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { IaAtendimentoConfig } from "@/lib/ia/ana-config";

const selectClass =
  "flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-700";

interface MsgSim { de: "cliente" | "ana"; texto: string; acao?: boolean }

export function IaAtendimentoForm({
  initial, zapiConfigured, chaveConfigurada,
}: { initial: IaAtendimentoConfig; zapiConfigured: boolean; chaveConfigurada: boolean }) {
  const router = useRouter();
  const [cfg, setCfg] = useState<IaAtendimentoConfig>(initial);
  const [saving, setSaving] = useState(false);
  const [salvo, setSalvo] = useState(false);
  const [erro, setErro] = useState("");

  const set = <K extends keyof IaAtendimentoConfig>(k: K, v: IaAtendimentoConfig[K]) =>
    setCfg((p) => ({ ...p, [k]: v }));

  async function salvar() {
    setSaving(true); setErro(""); setSalvo(false);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ iaAtendimento: cfg }),
    });
    setSaving(false);
    if (!res.ok) { setErro("Erro ao salvar. Tente novamente."); return; }
    setSalvo(true);
    router.refresh();
    setTimeout(() => setSalvo(false), 3000);
  }

  // ── Simulador ──
  const [conversa, setConversa] = useState<MsgSim[]>([]);
  const [texto, setTexto] = useState("");
  const [pensando, setPensando] = useState(false);
  const [erroSim, setErroSim] = useState("");
  const fimRef = useRef<HTMLDivElement>(null);

  async function enviarSim() {
    const t = texto.trim();
    if (!t || pensando) return;
    const nova: MsgSim[] = [...conversa, { de: "cliente", texto: t }];
    setConversa(nova); setTexto(""); setPensando(true); setErroSim("");
    try {
      const res = await fetch("/api/ia/simular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversa: nova.map(({ de, texto }) => ({ de, texto })) }),
      });
      const data = await res.json();
      if (!res.ok) { setErroSim(data.error ?? "Falha na simulação."); return; }
      const respostas: MsgSim[] = (data.eventos ?? []).map((e: { tipo: string; texto: string }) => ({
        de: "ana" as const, texto: e.texto, acao: e.tipo === "acao",
      }));
      setConversa([...nova, ...respostas]);
      setTimeout(() => fimRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
    } catch {
      setErroSim("Erro de conexão.");
    } finally {
      setPensando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Bot className="h-5 w-5 text-green-600" />
          {cfg.nome || "Ana"}, atendente virtual
          <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
            cfg.ativo ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
          }`}>
            {cfg.ativo ? "Ativa" : "Desligada"}
          </span>
        </CardTitle>
        <p className="mt-1 text-sm text-gray-500">
          Responde os novos contatos do WhatsApp: manda o catálogo, oferece amostra (só para São Paulo),
          envia a tabela de produtos e o link da loja quando perguntam preço e registra o pedido de amostra. Espera alguns
          segundos para juntar as mensagens do cliente antes de responder.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {(!chaveConfigurada || !zapiConfigured) && (
          <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {!chaveConfigurada && (
              <p className="flex items-start gap-1.5"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Falta a chave da API do Claude no servidor (variável ANTHROPIC_API_KEY na Vercel). Sem ela a Ana não responde.</p>
            )}
            {!zapiConfigured && (
              <p className="flex items-start gap-1.5"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                WhatsApp não configurado em Integrações.</p>
            )}
          </div>
        )}

        <label className="flex cursor-pointer items-center gap-3">
          <input type="checkbox" checked={cfg.ativo} onChange={(e) => set("ativo", e.target.checked)} className="h-4 w-4" />
          <span className="text-sm font-medium text-gray-800">Ativar atendimento automático no WhatsApp</span>
        </label>

        <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" checked={cfg.followUpAtivo} onChange={(e) => set("followUpAtivo", e.target.checked)} className="mt-0.5 h-4 w-4" />
          <span className="text-sm text-gray-800">
            <span className="font-medium">Follow-up de quem não comprou</span>
            <span className="block text-xs text-gray-500">
              Uma única mensagem, de 20 a 23 h depois da última do cliente, entre 8h e 20h. Não envia para quem comprou,
              pediu amostra, foi passado para a equipe ou já falou com alguém de vocês.
            </span>
          </span>
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="iaNome">Nome da atendente</Label>
            <Input id="iaNome" value={cfg.nome} maxLength={30} onChange={(e) => set("nome", e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="iaPublico">Quem ela atende</Label>
            <select id="iaPublico" className={selectClass} value={cfg.publico}
              onChange={(e) => set("publico", e.target.value as IaAtendimentoConfig["publico"])}>
              <option value="novos">Só números novos (nunca falaram com a empresa)</option>
              <option value="leads">Qualquer contato que não é cliente</option>
              <option value="todos">Todos os contatos</option>
            </select>
            {cfg.publico === "novos" && (
              <p className="text-xs text-gray-400">
                Atende só quem mandar a primeira mensagem depois que ela for ativada
                {cfg.ativo && cfg.ativadoEm
                  ? ` (desde ${new Date(cfg.ativadoEm).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })})`
                  : ""}
                . Clientes e contatos antigos continuam com a equipe.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-gray-800">Quando alguém da equipe escreve</p>
            <p className="text-xs text-gray-500">
              A {cfg.nome || "Ana"} sai da conversa e não volta mais a falar com aquele contato,
              mesmo que a mensagem tenha saído pelo celular ou pelo chat da FUNIUX.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="iaEspera">Espera antes de responder (segundos)</Label>
            <Input id="iaEspera" type="number" min={3} max={20} value={cfg.esperaSegundos}
              onChange={(e) => set("esperaSegundos", Number(e.target.value))} />
            <p className="text-xs text-gray-400">Mínimo 3. Junta as mensagens que o cliente manda em sequência.</p>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="iaCatalogo">Link do catálogo (PDF)</Label>
            <div className="flex gap-2">
              <Input id="iaCatalogo" value={cfg.catalogoUrl} onChange={(e) => set("catalogoUrl", e.target.value)} placeholder="https://..." />
              {cfg.catalogoUrl && (
                <a href={cfg.catalogoUrl} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 text-sm hover:bg-gray-50">
                  <FileText className="h-4 w-4" />Abrir
                </a>
              )}
            </div>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="iaTabela">Link da tabela de produtos, sem valores (PDF)</Label>
            <div className="flex gap-2">
              <Input id="iaTabela" value={cfg.tabelaUrl} onChange={(e) => set("tabelaUrl", e.target.value)} placeholder="https://..." />
              {cfg.tabelaUrl && (
                <a href={cfg.tabelaUrl} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 text-sm hover:bg-gray-50">
                  <FileText className="h-4 w-4" />Abrir
                </a>
              )}
            </div>
          </div>
        </div>

        {erro && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{erro}</p>}
        <div className="flex items-center gap-3">
          <Button type="button" onClick={salvar} disabled={saving}>
            {saving ? "Salvando..." : "Salvar"}
          </Button>
          {salvo && <span className="flex items-center gap-1 text-sm text-green-600"><CheckCircle className="h-4 w-4" />Salvo!</span>}
        </div>

        {/* Simulador */}
        <div className="rounded-lg border border-gray-200">
          <div className="flex items-center justify-between border-b border-gray-100 px-3 py-2">
            <p className="text-sm font-semibold text-gray-800">Testar conversa</p>
            <button type="button" onClick={() => { setConversa([]); setErroSim(""); }}
              className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-800">
              <RotateCcw className="h-3 w-3" />Recomeçar
            </button>
          </div>
          <div className="max-h-96 space-y-2 overflow-y-auto bg-[#efeae2] p-3">
            {conversa.length === 0 && (
              <p className="py-6 text-center text-xs text-gray-500">
                Escreva como se fosse um cliente que clicou no anúncio. Nada é enviado pelo WhatsApp; usa as configurações salvas.
              </p>
            )}
            {conversa.map((m, i) => (
              <div key={i} className={`flex ${m.de === "cliente" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[80%] whitespace-pre-wrap rounded-lg px-3 py-1.5 text-sm shadow-sm ${
                  m.acao ? "border border-dashed border-gray-400 bg-white/70 italic text-gray-600"
                  : m.de === "cliente" ? "bg-[#d9fdd3] text-gray-900" : "bg-white text-gray-900"
                }`}>
                  {m.texto}
                </div>
              </div>
            ))}
            {pensando && (
              <div className="flex justify-start">
                <div className="flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs text-gray-500 shadow-sm">
                  <Loader2 className="h-3 w-3 animate-spin" />{cfg.nome || "Ana"} está digitando...
                </div>
              </div>
            )}
            <div ref={fimRef} />
          </div>
          {erroSim && <p className="border-t border-gray-100 px-3 py-2 text-xs text-red-600">{erroSim}</p>}
          <div className="flex gap-2 border-t border-gray-100 p-2">
            <Input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Mensagem do cliente..."
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviarSim(); } }} />
            <Button type="button" onClick={enviarSim} disabled={pensando || !texto.trim()}>
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
