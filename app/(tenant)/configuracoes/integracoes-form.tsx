"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DATAFY_BASE, FUNIUX_BASE } from "@/lib/zapi";
import {
  CheckCircle, CreditCard, Eye, EyeOff, Link2, FileText,
  AlertCircle, User, LogOut, Loader2, Mail, MessageCircle, Landmark,
} from "lucide-react";

const selectClass =
  "flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-700 focus:ring-offset-2";

interface MpAccount {
  id:       number;
  nickname: string | null;
  email:    string | null;
  fullName: string | null;
  siteId:   string | null;
}

interface ConcResultado {
  nossoNumero: string;
  // consulta
  encontrado?: boolean;
  situacao?: string | null;
  vencimento?: string | null;
  valor?: string | null;
  motivoBaixa?: string | null;
  erro?: string | null;
  // baixa
  ok?: boolean;
  pulado?: boolean;
  status?: number;
  mensagem?: string | null;
  vinculo?: {
    paymentId: string; pagamentoStatus: string; valor: number;
    orderId: string; pedidoStatus: string; cliente: string | null;
  } | null;
}

interface Props {
  initial: {
    mpPublicKey:    string | null;
    mpAccessToken:  string | null;
    focusNfeToken:  string | null;
    nfeAmbiente:    string | null;
    emailRemetente: string | null;
    zapiInstanceId: string | null;
    zapiToken:      string | null;
    datafyWebhookSecret: string | null;
    waApiBase:      string | null;
    waWabaId:       string | null;
    itauClientId:     string | null;
    itauClientSecret: string | null;
    itauCertificado:  string | null;
    itauChavePrivada: string | null;
    itauAgencia:      string | null;
    itauConta:        string | null;
    itauContaDac:     string | null;
    itauAmbiente:     string | null;
    itauMultaPct:     number;
    itauJurosMesPct:  number;
    itauDiasCarencia: number;
  };
}

export function IntegracoesForm({ initial }: Props) {
  const router       = useRouter();
  const searchParams = useSearchParams();

  // Lê feedback do OAuth via URL param e limpa a URL logo depois
  const [oauthMsg, setOauthMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    const mp   = searchParams.get("mp");
    const erro = searchParams.get("erro");
    if (mp === "conectado") {
      setOauthMsg({ type: "success", text: "Mercado Pago conectado com sucesso!" });
      router.replace("/configuracoes");
    } else if (erro) {
      setOauthMsg({ type: "error", text: decodeURIComponent(erro) });
      router.replace("/configuracoes");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // URL pública do webhook do WhatsApp (para colar no painel do provedor)
  useEffect(() => {
    if (typeof window !== "undefined") {
      setWebhookUrl(`${window.location.origin}/api/webhooks/whatsapp`);
    }
  }, []);

  // ── Mercado Pago state ────────────────────────────────────────────────────────
  const [mpConfigured,  setMpConfigured]  = useState(!!(initial.mpPublicKey && initial.mpAccessToken));
  const [mpPublicKey,   setMpPublicKey]   = useState(initial.mpPublicKey   ?? "");
  const [mpAccessToken, setMpAccessToken] = useState(initial.mpAccessToken ?? "");
  const [showMpToken,   setShowMpToken]   = useState(false);
  const [loadingMp,     setLoadingMp]     = useState(false);
  const [successMp,     setSuccessMp]     = useState(false);
  const [errorMp,       setErrorMp]       = useState("");

  // Conta MP conectada
  const [mpAccount,        setMpAccount]        = useState<MpAccount | null>(null);
  const [mpAccountLoading, setMpAccountLoading] = useState(false);
  const [disconnecting,    setDisconnecting]    = useState(false);

  // Busca info da conta quando configurado
  useEffect(() => {
    if (!mpConfigured) return;
    setMpAccountLoading(true);
    fetch("/api/configuracoes/mp-info")
      .then((r) => r.json())
      .then((data) => {
        if (data.email || data.nickname) setMpAccount(data);
      })
      .catch(() => {})
      .finally(() => setMpAccountLoading(false));
  }, [mpConfigured]);

  // ── Focus NF-e state ─────────────────────────────────────────────────────────
  const [focusNfeToken, setFocusNfeToken] = useState(initial.focusNfeToken ?? "");
  const [nfeAmbiente,   setNfeAmbiente]   = useState(initial.nfeAmbiente   ?? "homologacao");
  const [showNfeToken,  setShowNfeToken]  = useState(false);
  const [loadingNfe,    setLoadingNfe]    = useState(false);
  const [successNfe,    setSuccessNfe]    = useState(false);
  const [errorNfe,      setErrorNfe]      = useState("");

  // ── E-mail remetente state ────────────────────────────────────────────────────
  const [emailRemetente, setEmailRemetente] = useState(initial.emailRemetente ?? "");
  const [loadingEmail,   setLoadingEmail]   = useState(false);
  const [successEmail,   setSuccessEmail]   = useState(false);
  const [errorEmail,     setErrorEmail]     = useState("");

  // ── Z-API state ───────────────────────────────────────────────────────────────
  const [zapiInstanceId,  setZapiInstanceId]  = useState(initial.zapiInstanceId ?? "");
  const [zapiToken,       setZapiToken]       = useState(initial.zapiToken ?? "");
  const [datafyWebhookSecret, setDatafyWebhookSecret] = useState(initial.datafyWebhookSecret ?? "");
  const [waProvedor, setWaProvedor] = useState<"funiux" | "datafy" | "outro">(
    !initial.waApiBase ? (initial.zapiToken ? "datafy" : "funiux")
    : initial.waApiBase === FUNIUX_BASE ? "funiux"
    : initial.waApiBase === DATAFY_BASE ? "datafy" : "outro",
  );
  const [waApiBaseOutro, setWaApiBaseOutro] = useState(
    initial.waApiBase && initial.waApiBase !== FUNIUX_BASE && initial.waApiBase !== DATAFY_BASE ? initial.waApiBase : "",
  );
  const [waWabaId, setWaWabaId] = useState(initial.waWabaId ?? "");
  const nomeProvedor = waProvedor === "funiux" ? "FUNIUX" : waProvedor === "datafy" ? "Datafy" : "provedor";
  const [showWebhookSecret, setShowWebhookSecret] = useState(false);
  const [webhookUrl,      setWebhookUrl]      = useState("");
  const [copiedWebhook,   setCopiedWebhook]   = useState(false);
  const [showZapiToken,   setShowZapiToken]   = useState(false);
  const [loadingZapi,     setLoadingZapi]     = useState(false);
  const [successZapi,     setSuccessZapi]     = useState(false);
  const [errorZapi,       setErrorZapi]       = useState("");
  const [testingZapi,     setTestingZapi]     = useState(false);
  const [testResultZapi,  setTestResultZapi]  = useState<{ ok: boolean; msg: string } | null>(null);

  // ── Itaú (API de Cobrança) state ─────────────────────────────────────────────
  const [itauClientId,     setItauClientId]     = useState(initial.itauClientId     ?? "");
  const [itauClientSecret, setItauClientSecret] = useState(initial.itauClientSecret ?? "");
  const [itauCertificado,  setItauCertificado]  = useState(initial.itauCertificado  ?? "");
  const [itauChavePrivada, setItauChavePrivada] = useState(initial.itauChavePrivada ?? "");
  const [itauAgencia,      setItauAgencia]      = useState(initial.itauAgencia      ?? "");
  const [itauConta,        setItauConta]        = useState(initial.itauConta        ?? "");
  const [itauContaDac,     setItauContaDac]     = useState(initial.itauContaDac     ?? "");
  const [itauAmbiente,     setItauAmbiente]     = useState(initial.itauAmbiente     ?? "Validacao");
  const [itauMultaPct,     setItauMultaPct]     = useState(String(initial.itauMultaPct ?? 4));
  const [itauJurosMesPct,  setItauJurosMesPct]  = useState(String(initial.itauJurosMesPct ?? 1));
  const [itauDiasCarencia, setItauDiasCarencia] = useState(String(initial.itauDiasCarencia ?? 1));
  const [showItauSecret,   setShowItauSecret]   = useState(false);
  const [loadingItau,      setLoadingItau]      = useState(false);
  const [successItau,      setSuccessItau]      = useState(false);
  const [errorItau,        setErrorItau]        = useState("");

  // Conciliação de boletos (consultar / baixar por Nosso Número)
  const [concNumeros,   setConcNumeros]   = useState("");
  const [concForcar,    setConcForcar]    = useState(false);
  const [concLoading,   setConcLoading]   = useState<"consultar" | "baixar" | null>(null);
  const [concErro,      setConcErro]      = useState("");
  const [concResultados, setConcResultados] = useState<ConcResultado[]>([]);

  async function conciliarBoletos(acao: "consultar" | "baixar") {
    const nossoNumeros = concNumeros.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (nossoNumeros.length === 0) {
      setConcErro("Informe ao menos um Nosso Número (um por linha ou separados por vírgula).");
      return;
    }
    if (acao === "baixar" && !confirm(
      `Baixar ${nossoNumeros.length} boleto(s) no Itaú? Isso cancela o boleto no banco e não pode ser desfeito.`,
    )) return;

    setConcLoading(acao);
    setConcErro("");
    setConcResultados([]);
    try {
      const res  = await fetch("/api/configuracoes/itau-boletos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acao, nossoNumeros, forcar: concForcar }),
      });
      const data = await res.json();
      if (!res.ok) {
        setConcErro(data.error ?? "Falha ao falar com o Itaú.");
        return;
      }
      setConcResultados(data.resultados ?? []);
    } catch {
      setConcErro("Erro de conexão.");
    } finally {
      setConcLoading(null);
    }
  }

  // id_beneficiario = Agência(4) + "00" + Conta(5) + DAC(1)
  const idBeneficiario =
    itauAgencia && itauConta && itauContaDac
      ? `${itauAgencia.padStart(4, "0")}00${itauConta.padStart(5, "0")}${itauContaDac}`
      : "";

  async function lerArquivo(
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (v: string) => void,
  ) {
    const file = e.target.files?.[0];
    if (!file) return;
    setter((await file.text()).trim());
  }

  // Registro do webhook de baixa no Itaú
  const [regWebhook,     setRegWebhook]     = useState(false);
  const [resultWebhook,  setResultWebhook]  = useState<{ ok: boolean; msg: string } | null>(null);

  async function registrarWebhook() {
    setRegWebhook(true);
    setResultWebhook(null);
    try {
      const res  = await fetch("/api/configuracoes/itau-webhook", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setResultWebhook({ ok: true, msg: "Webhook registrado no Itaú! A baixa dos boletos será automática." });
      } else {
        // Extrai a mensagem que o Itaú devolveu (data.data) para diagnóstico
        const itau = data.data as
          | { mensagem?: string; messages?: Array<{ mensagem?: string }>;
              campos?: Array<{ campo?: string; mensagem?: string }> }
          | string | undefined;
        let detalhe = "";
        if (typeof itau === "string") detalhe = itau;
        else if (itau?.campos?.length) detalhe = itau.campos.map((c) => `${c.campo}: ${c.mensagem}`).join("; ");
        else detalhe = itau?.mensagem ?? itau?.messages?.[0]?.mensagem ?? (itau ? JSON.stringify(itau).slice(0, 300) : "");
        const status = data.status ? ` [HTTP ${data.status}]` : "";
        setResultWebhook({
          ok: false,
          msg: `${data.error ?? "Não foi possível registrar o webhook."}${status}${detalhe ? " — " + detalhe : ""}`,
        });
      }
    } catch {
      setResultWebhook({ ok: false, msg: "Erro de conexão ao registrar o webhook." });
    } finally {
      setRegWebhook(false);
    }
  }

  async function saveItau(e: React.FormEvent) {
    e.preventDefault();
    setLoadingItau(true);
    setErrorItau("");
    setSuccessItau(false);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itauClientId:     itauClientId     || null,
        itauClientSecret: itauClientSecret || null,
        itauCertificado:  itauCertificado  || null,
        itauChavePrivada: itauChavePrivada || null,
        itauAgencia:      itauAgencia      || null,
        itauConta:        itauConta        || null,
        itauContaDac:     itauContaDac     || null,
        itauAmbiente,
        itauMultaPct:     Number(String(itauMultaPct).replace(",", ".")) || 0,
        itauJurosMesPct:  Number(String(itauJurosMesPct).replace(",", ".")) || 0,
        itauDiasCarencia: Math.max(1, parseInt(itauDiasCarencia, 10) || 1),
      }),
    });
    setLoadingItau(false);
    if (!res.ok) {
      setErrorItau("Erro ao salvar. Verifique os dados.");
    } else {
      setSuccessItau(true);
      router.refresh();
      setTimeout(() => setSuccessItau(false), 3000);
    }
  }

  // ── Salvar credenciais MP manualmente ────────────────────────────────────────
  async function saveMp(e: React.FormEvent) {
    e.preventDefault();
    setLoadingMp(true);
    setErrorMp("");
    setSuccessMp(false);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mpPublicKey: mpPublicKey || null, mpAccessToken: mpAccessToken || null }),
    });
    setLoadingMp(false);
    if (!res.ok) {
      setErrorMp("Erro ao salvar. Verifique os dados e tente novamente.");
    } else {
      setSuccessMp(true);
      setMpConfigured(!!(mpPublicKey && mpAccessToken));
      router.refresh();
      setTimeout(() => setSuccessMp(false), 3000);
    }
  }

  // ── Desconectar MP ────────────────────────────────────────────────────────────
  async function disconnectMp() {
    setDisconnecting(true);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mpPublicKey: null, mpAccessToken: null }),
    });
    setDisconnecting(false);
    if (res.ok) {
      setMpPublicKey("");
      setMpAccessToken("");
      setMpConfigured(false);
      setMpAccount(null);
      router.refresh();
    }
  }

  // ── Salvar NF-e ──────────────────────────────────────────────────────────────
  async function saveNfe(e: React.FormEvent) {
    e.preventDefault();
    setLoadingNfe(true);
    setErrorNfe("");
    setSuccessNfe(false);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ focusNfeToken: focusNfeToken || null, nfeAmbiente }),
    });
    setLoadingNfe(false);
    if (!res.ok) {
      setErrorNfe("Erro ao salvar. Verifique os dados e tente novamente.");
    } else {
      setSuccessNfe(true);
      router.refresh();
      setTimeout(() => setSuccessNfe(false), 3000);
    }
  }

  // ── Salvar e-mail remetente ───────────────────────────────────────────────────
  async function saveEmail(e: React.FormEvent) {
    e.preventDefault();
    setLoadingEmail(true);
    setErrorEmail("");
    setSuccessEmail(false);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emailRemetente: emailRemetente || null }),
    });
    setLoadingEmail(false);
    if (!res.ok) {
      setErrorEmail("Erro ao salvar. Verifique o endereço e tente novamente.");
    } else {
      setSuccessEmail(true);
      router.refresh();
      setTimeout(() => setSuccessEmail(false), 3000);
    }
  }

  // ── Salvar Z-API ─────────────────────────────────────────────────────────────
  async function saveZapi(e: React.FormEvent) {
    e.preventDefault();
    setLoadingZapi(true);
    setErrorZapi("");
    setSuccessZapi(false);
    setTestResultZapi(null);
    const res = await fetch("/api/configuracoes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        zapiInstanceId: zapiInstanceId || null,
        zapiToken:      zapiToken      || null,
        datafyWebhookSecret: datafyWebhookSecret || null,
        waApiBase: waProvedor === "funiux" ? FUNIUX_BASE
          : waProvedor === "datafy" ? DATAFY_BASE
          : (waApiBaseOutro.trim().replace(/\/+$/, "") || null),
        waWabaId: waWabaId.trim() || null,
      }),
    });
    setLoadingZapi(false);
    if (!res.ok) {
      setErrorZapi("Erro ao salvar. Verifique os dados.");
    } else {
      setSuccessZapi(true);
      router.refresh();
      setTimeout(() => setSuccessZapi(false), 3000);
    }
  }

  async function testZapi() {
    setTestingZapi(true);
    setTestResultZapi(null);
    try {
      const res = await fetch("/api/zapi/test", { method: "POST" });
      const data = await res.json();
      if (res.ok && data.connected) {
        setTestResultZapi({ ok: true, msg: `WhatsApp conectado e pronto para disparos!${data.status ? ` (${data.status})` : ""}` });
      } else {
        setTestResultZapi({ ok: false, msg: data.error ?? `Número não encontrado. Verifique o ID do número e o token no painel ${nomeProvedor}.` });
      }
    } catch {
      setTestResultZapi({ ok: false, msg: `Não foi possível conectar ao ${nomeProvedor}.` });
    } finally {
      setTestingZapi(false);
    }
  }

  const nfeConfigured  = !!initial.focusNfeToken;
  const zapiConfigured = !!(initial.zapiInstanceId && initial.zapiToken);
  const itauConfigured = !!(
    initial.itauClientId && initial.itauClientSecret &&
    initial.itauCertificado && initial.itauChavePrivada &&
    initial.itauAgencia && initial.itauConta
  );

  return (
    <div className="space-y-4">
      {/* ── Mercado Pago ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-5 w-5 text-blue-500" />
            Mercado Pago
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
                mpConfigured ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
              }`}
            >
              {mpConfigured ? "Conectado" : "Pendente"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-gray-500">
            Gere links e QR codes de pagamento diretamente dos pedidos.
          </p>

          {/* Feedback OAuth */}
          {oauthMsg && (
            <div
              className={`mb-4 flex items-start gap-2 rounded-lg px-3 py-2.5 text-sm ${
                oauthMsg.type === "success"
                  ? "border border-green-200 bg-green-50 text-green-700"
                  : "border border-red-200 bg-red-50 text-red-700"
              }`}
            >
              {oauthMsg.type === "success"
                ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
                : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{oauthMsg.text}</span>
            </div>
          )}

          {/* ── Conta conectada ── */}
          {mpConfigured && (
            <div className="mb-5 rounded-xl border border-green-200 bg-green-50 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-green-100">
                    {mpAccountLoading
                      ? <Loader2 className="h-5 w-5 animate-spin text-green-600" />
                      : <User className="h-5 w-5 text-green-600" />
                    }
                  </div>
                  <div>
                    {mpAccountLoading ? (
                      <p className="text-sm text-green-700">Carregando dados da conta...</p>
                    ) : mpAccount ? (
                      <>
                        <p className="text-sm font-semibold text-green-800">
                          {mpAccount.fullName ?? mpAccount.nickname ?? "Conta conectada"}
                        </p>
                        {mpAccount.email && (
                          <p className="text-xs text-green-600">{mpAccount.email}</p>
                        )}
                        {mpAccount.nickname && mpAccount.nickname !== mpAccount.fullName && (
                          <p className="text-xs text-green-500">@{mpAccount.nickname}</p>
                        )}
                      </>
                    ) : (
                      <p className="text-sm font-semibold text-green-800">Conta conectada</p>
                    )}
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-green-600">
                      <CheckCircle className="h-3 w-3" />
                      Mercado Pago ativo
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={disconnectMp}
                  disabled={disconnecting}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-50 disabled:opacity-60"
                >
                  {disconnecting
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <LogOut className="h-3.5 w-3.5" />
                  }
                  {disconnecting ? "Desconectando..." : "Desconectar"}
                </button>
              </div>
            </div>
          )}

          {/* Botão OAuth */}
          <a
            href="/api/auth/mercadopago"
            className="mb-5 flex items-center gap-3 rounded-lg border border-[#009EE3]/30 bg-[#009EE3]/5 px-4 py-3 transition hover:bg-[#009EE3]/10"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#009EE3]/15">
              <Link2 className="h-4 w-4 text-[#009EE3]" />
            </div>
            <div className="flex-1">
              <p className="text-sm font-medium text-gray-800">
                {mpConfigured ? "Reconectar Mercado Pago" : "Conectar Mercado Pago"}
              </p>
              <p className="text-xs text-gray-400">
                {mpConfigured
                  ? "Clique para renovar a autorização OAuth"
                  : "Autorize com um clique, sem precisar copiar chaves"}
              </p>
            </div>
            <span className="rounded-lg bg-[#009EE3] px-3 py-1.5 text-xs font-semibold text-white">
              {mpConfigured ? "Reconectar" : "Conectar"}
            </span>
          </a>

          <div className="relative mb-4">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-200" />
            </div>
            <div className="relative flex justify-center">
              <span className="bg-white px-3 text-xs text-gray-400">ou configure manualmente</span>
            </div>
          </div>

          <form onSubmit={saveMp} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="mpPublicKey">Public Key</Label>
              <Input
                id="mpPublicKey"
                placeholder="APP_USR-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                value={mpPublicKey}
                onChange={(e) => setMpPublicKey(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-gray-400">Usada no frontend para inicializar o Checkout Pro.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mpAccessToken">Access Token</Label>
              <div className="relative">
                <Input
                  id="mpAccessToken"
                  type={showMpToken ? "text" : "password"}
                  placeholder="APP_USR-xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={mpAccessToken}
                  onChange={(e) => setMpAccessToken(e.target.value)}
                  autoComplete="off"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowMpToken(!showMpToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showMpToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="text-xs text-gray-400">Chave secreta para criar preferências de pagamento.</p>
            </div>
            {errorMp && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{errorMp}</p>
            )}
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={loadingMp}>
                {loadingMp ? "Salvando..." : "Salvar credenciais"}
              </Button>
              {successMp && (
                <span className="flex items-center gap-1 text-sm text-green-600">
                  <CheckCircle className="h-4 w-4" />
                  Salvo com sucesso!
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {/* ── Boleto Itaú (API de Cobrança) ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Landmark className="h-5 w-5 text-orange-500" />
            Boleto Itaú — API de Cobrança
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
                itauConfigured ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
              }`}
            >
              {itauConfigured ? "Configurado" : "Pendente"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-gray-500">
            Emite boleto registrado direto no Itaú (carteira 109). O vencimento usa o
            prazo de boleto cadastrado no cliente.
          </p>

          <form onSubmit={saveItau} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="itauClientId">Client ID</Label>
                <Input
                  id="itauClientId"
                  placeholder="Recebido no e-mail do Itaú"
                  value={itauClientId}
                  onChange={(e) => setItauClientId(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="itauClientSecret">Client Secret</Label>
                <div className="relative">
                  <Input
                    id="itauClientSecret"
                    type={showItauSecret ? "text" : "password"}
                    placeholder="Gerado na etapa do certificado"
                    value={itauClientSecret}
                    onChange={(e) => setItauClientSecret(e.target.value)}
                    autoComplete="off"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowItauSecret(!showItauSecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showItauSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            {/* Certificado e chave */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="itauCertFile">Certificado (.crt)</Label>
                <input
                  id="itauCertFile"
                  type="file"
                  accept=".crt,.pem,.cer,text/plain"
                  onChange={(e) => lerArquivo(e, setItauCertificado)}
                  className="block w-full text-sm text-gray-500 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium hover:file:bg-gray-200"
                />
                <p className={`text-xs ${itauCertificado ? "text-green-600" : "text-gray-400"}`}>
                  {itauCertificado ? "✓ Certificado carregado" : "Selecione o itau_certificado.crt"}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="itauKeyFile">Chave privada (.key)</Label>
                <input
                  id="itauKeyFile"
                  type="file"
                  accept=".key,.pem,text/plain"
                  onChange={(e) => lerArquivo(e, setItauChavePrivada)}
                  className="block w-full text-sm text-gray-500 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium hover:file:bg-gray-200"
                />
                <p className={`text-xs ${itauChavePrivada ? "text-green-600" : "text-gray-400"}`}>
                  {itauChavePrivada ? "✓ Chave carregada" : "Selecione o itau_chave.key"}
                </p>
              </div>
            </div>

            {/* Conta */}
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="itauAgencia">Agência</Label>
                <Input
                  id="itauAgencia"
                  placeholder="0000"
                  maxLength={4}
                  value={itauAgencia}
                  onChange={(e) => setItauAgencia(e.target.value.replace(/\D/g, ""))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="itauConta">Conta (sem dígito)</Label>
                <Input
                  id="itauConta"
                  placeholder="00000"
                  maxLength={5}
                  value={itauConta}
                  onChange={(e) => setItauConta(e.target.value.replace(/\D/g, ""))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="itauContaDac">DAC</Label>
                <Input
                  id="itauContaDac"
                  placeholder="0"
                  maxLength={1}
                  value={itauContaDac}
                  onChange={(e) => setItauContaDac(e.target.value.replace(/\D/g, ""))}
                />
              </div>
            </div>

            {idBeneficiario && (
              <p className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">
                <span className="font-medium">id_beneficiario:</span>{" "}
                <code>{idBeneficiario}</code>{" "}
                <span className="text-gray-400">(agência + 00 + conta + DAC)</span>
              </p>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="itauAmbiente">Ambiente</Label>
              <select
                id="itauAmbiente"
                value={itauAmbiente}
                onChange={(e) => setItauAmbiente(e.target.value)}
                className={selectClass}
              >
                <option value="Validacao">Validação (teste — não registra o boleto)</option>
                <option value="Efetivacao">Efetivação (produção — registra de verdade)</option>
              </select>
              <p className="text-xs text-gray-400">
                Comece em Validação. Só mude para Efetivação após homologar com o Itaú.
              </p>
            </div>

            {/* Encargos após o vencimento */}
            <div className="space-y-2 rounded-lg border border-gray-200 p-3">
              <p className="text-sm font-medium text-gray-800">Juros e multa após o vencimento</p>
              <p className="text-xs text-gray-500">
                Registrados no boleto: o Itaú calcula e cobra o valor atualizado sozinho quando o
                cliente paga em atraso. Vale para os boletos emitidos daqui em diante. Use 0 para isentar.
              </p>
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="itauMultaPct">Multa (% sobre o valor)</Label>
                  <Input
                    id="itauMultaPct"
                    type="number" step="0.01" min="0" max="20" inputMode="decimal"
                    value={itauMultaPct}
                    onChange={(e) => setItauMultaPct(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="itauJurosMesPct">Juros (% ao mês)</Label>
                  <Input
                    id="itauJurosMesPct"
                    type="number" step="0.01" min="0" max="10" inputMode="decimal"
                    value={itauJurosMesPct}
                    onChange={(e) => setItauJurosMesPct(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="itauDiasCarencia">Começa a contar (dias após o venc.)</Label>
                  <Input
                    id="itauDiasCarencia"
                    type="number" step="1" min="1" max="30"
                    value={itauDiasCarencia}
                    onChange={(e) => setItauDiasCarencia(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-gray-400">
                Os juros são aplicados pro rata dia pelo banco (1% ao mês ≈ 0,033% ao dia).
              </p>
            </div>

            {errorItau && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{errorItau}</p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={loadingItau}>
                {loadingItau ? "Salvando..." : "Salvar credenciais Itaú"}
              </Button>
              {itauConfigured && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={regWebhook}
                  onClick={registrarWebhook}
                >
                  {regWebhook ? (
                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Registrando...</>
                  ) : (
                    "Registrar webhook de baixa"
                  )}
                </Button>
              )}
              {successItau && (
                <span className="flex items-center gap-1 text-sm text-green-600">
                  <CheckCircle className="h-4 w-4" />
                  Salvo com sucesso!
                </span>
              )}
            </div>

            {resultWebhook && (
              <div
                className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${
                  resultWebhook.ok
                    ? "border border-green-200 bg-green-50 text-green-700"
                    : "border border-amber-200 bg-amber-50 text-amber-700"
                }`}
              >
                {resultWebhook.ok
                  ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                <span>{resultWebhook.msg}</span>
              </div>
            )}
          </form>

          {/* ── Conciliação de boletos ── */}
          {itauConfigured && (
            <div className="mt-6 space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4">
              <div>
                <p className="text-sm font-semibold text-gray-800">Conciliação de boletos</p>
                <p className="text-xs text-gray-500">
                  Consulte a situação no Itaú ou baixe (cancele) boletos pelo Nosso Número —
                  útil para boletos que ficaram no banco após uma reemissão ou um pedido cancelado.
                  Um número por linha ou separados por vírgula (máx. 40 por vez).
                </p>
              </div>
              <textarea
                value={concNumeros}
                onChange={(e) => setConcNumeros(e.target.value)}
                rows={3}
                placeholder={"00000337\n00000338\n345"}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              <label className="flex items-center gap-2 text-xs text-gray-600">
                <input
                  type="checkbox"
                  checked={concForcar}
                  onChange={(e) => setConcForcar(e.target.checked)}
                />
                Forçar baixa mesmo se o número for o boleto ativo de um pedido em andamento
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!!concLoading}
                  onClick={() => conciliarBoletos("consultar")}
                >
                  {concLoading === "consultar"
                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Consultando...</>
                    : "Consultar situação no Itaú"}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!!concLoading || itauAmbiente !== "Efetivacao"}
                  onClick={() => conciliarBoletos("baixar")}
                  title={itauAmbiente !== "Efetivacao" ? "Só em ambiente de Efetivação" : "Baixar (cancelar) no Itaú"}
                >
                  {concLoading === "baixar"
                    ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Baixando...</>
                    : "Baixar boletos no Itaú"}
                </Button>
              </div>
              {concErro && (
                <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{concErro}</p>
              )}
              {concResultados.length > 0 && (
                <div className="overflow-x-auto rounded-md border border-gray-200 bg-white">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-100 text-left text-gray-600">
                      <tr>
                        <th className="px-2 py-1.5 font-medium">Nosso Nº</th>
                        <th className="px-2 py-1.5 font-medium">Itaú</th>
                        <th className="px-2 py-1.5 font-medium">No sistema</th>
                      </tr>
                    </thead>
                    <tbody>
                      {concResultados.map((r) => {
                        const itau = r.erro
                          ? `Erro: ${r.erro}`
                          : r.ok !== undefined
                            ? (r.ok ? "Baixado ✔" : r.pulado ? `Pulado — ${r.mensagem ?? ""}` : `Recusado (HTTP ${r.status ?? "?"}) ${r.mensagem ?? ""}`)
                            : r.encontrado
                              ? `${r.situacao ?? "?"}${r.vencimento ? ` · venc. ${r.vencimento}` : ""}${r.valor ? ` · ${r.valor}` : ""}${r.motivoBaixa ? ` · ${r.motivoBaixa}` : ""}`
                              : "Não encontrado";
                        const ok = r.erro ? false : r.ok !== undefined ? r.ok : (r.situacao ?? "").toUpperCase().includes("EM ABERTO") ? false : true;
                        return (
                          <tr key={r.nossoNumero} className="border-t border-gray-100">
                            <td className="px-2 py-1.5 font-mono">{r.nossoNumero}</td>
                            <td className={`px-2 py-1.5 ${ok ? "text-gray-700" : "text-amber-700"}`}>{itau}</td>
                            <td className="px-2 py-1.5 text-gray-600">
                              {r.vinculo
                                ? `${r.vinculo.cliente ?? "—"} · pagto ${r.vinculo.pagamentoStatus} · pedido ${r.vinculo.pedidoStatus} · R$ ${r.vinculo.valor.toFixed(2)}`
                                : "sem pagamento vinculado (órfão)"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Integração SEFAZ ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-5 w-5 text-green-600" />
            Integração SEFAZ
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
                nfeConfigured ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
              }`}
            >
              {nfeConfigured ? "Configurado" : "Pendente"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveNfe} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="focusNfeToken">Token da API</Label>
              <div className="relative">
                <Input
                  id="focusNfeToken"
                  type={showNfeToken ? "text" : "password"}
                  placeholder="Seu token da Focus NF-e"
                  value={focusNfeToken}
                  onChange={(e) => setFocusNfeToken(e.target.value)}
                  autoComplete="off"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowNfeToken(!showNfeToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showNfeToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="nfeAmbiente">Ambiente</Label>
              <select
                id="nfeAmbiente"
                value={nfeAmbiente}
                onChange={(e) => setNfeAmbiente(e.target.value)}
                className={selectClass}
              >
                <option value="homologacao">Homologação (testes)</option>
                <option value="producao">Produção</option>
              </select>
              <p className="text-xs text-gray-400">
                Use homologação para testar sem emitir notas reais.
              </p>
            </div>

            {errorNfe && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{errorNfe}</p>
            )}
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={loadingNfe}>
                {loadingNfe ? "Salvando..." : "Salvar configuração NF-e"}
              </Button>
              {successNfe && (
                <span className="flex items-center gap-1 text-sm text-green-600">
                  <CheckCircle className="h-4 w-4" />
                  Salvo com sucesso!
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
      {/* ── E-mail de Envio ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Mail className="h-5 w-5 text-blue-500" />
            E-mail de Envio
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
                initial.emailRemetente
                  ? "bg-green-100 text-green-700"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              {initial.emailRemetente ? "Configurado" : "Padrão do sistema"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-gray-500">
            Define o endereço remetente usado nas notificações de pedido enviadas aos clientes.
            Deixe em branco para usar o padrão do sistema.
          </p>
          <form onSubmit={saveEmail} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="emailRemetente">Remetente (From)</Label>
              <Input
                id="emailRemetente"
                type="text"
                placeholder="ex: pedidos@suaempresa.com.br"
                value={emailRemetente}
                onChange={(e) => setEmailRemetente(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-gray-400">
                ⚠️ O domínio deste e-mail deve estar verificado na sua conta{" "}
                <a
                  href="https://resend.com/domains"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline hover:text-gray-600"
                >
                  Resend
                </a>
                , caso contrário os envios serão rejeitados.
              </p>
            </div>

            {errorEmail && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{errorEmail}</p>
            )}
            <div className="flex items-center gap-3">
              <Button type="submit" disabled={loadingEmail}>
                {loadingEmail ? "Salvando..." : "Salvar e-mail"}
              </Button>
              {successEmail && (
                <span className="flex items-center gap-1 text-sm text-green-600">
                  <CheckCircle className="h-4 w-4" />
                  Salvo com sucesso!
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
      {/* ── Z-API (WhatsApp) ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageCircle className="h-5 w-5 text-green-500" />
            WhatsApp — API oficial ({nomeProvedor})
            <span
              className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${
                zapiConfigured ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"
              }`}
            >
              {zapiConfigured ? "Configurado" : "Pendente"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-gray-500">
            Envie mensagens e faça disparos pelo WhatsApp diretamente do sistema, pela API
            oficial da Meta. Os dados (ID do número, ID da conta e token sk_live_...) estão no
            painel do provedor.
          </p>

          <form onSubmit={saveZapi} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="waProvedor">Provedor</Label>
              <select
                id="waProvedor"
                className={selectClass}
                value={waProvedor}
                onChange={(e) => setWaProvedor(e.target.value as "funiux" | "datafy" | "outro")}
              >
                <option value="funiux">FUNIUX (Aurora)</option>
                <option value="datafy">Datafy</option>
                <option value="outro">Outro (compatível com a Meta Cloud API)</option>
              </select>
              {waProvedor === "outro" && (
                <Input
                  placeholder="https://.../v1"
                  value={waApiBaseOutro}
                  onChange={(e) => setWaApiBaseOutro(e.target.value)}
                  autoComplete="off"
                  className="font-mono text-xs"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="zapiInstanceId">ID do número (phone_number_id)</Label>
              <Input
                id="zapiInstanceId"
                placeholder="ID do número (ex: 123456789012345)"
                value={zapiInstanceId}
                onChange={(e) => setZapiInstanceId(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-gray-400">
                ID do número conectado no painel {nomeProvedor}.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="waWabaId">ID da conta (waba_id)</Label>
              <Input
                id="waWabaId"
                placeholder="ex: 1855698158740413"
                value={waWabaId}
                onChange={(e) => setWaWabaId(e.target.value)}
                autoComplete="off"
              />
              <p className="text-xs text-gray-400">
                Usado para cadastrar e consultar os modelos de mensagem (lembrete de boleto).
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="zapiToken">Token ({nomeProvedor})</Label>
              <div className="relative">
                <Input
                  id="zapiToken"
                  type={showZapiToken ? "text" : "password"}
                  placeholder="sk_live_..."
                  value={zapiToken}
                  onChange={(e) => setZapiToken(e.target.value)}
                  autoComplete="off"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowZapiToken(!showZapiToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showZapiToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <p className="text-xs text-gray-400">
                Token gerado no painel após conectar o número (formato sk_live_...).
              </p>
            </div>

            {/* Webhook de recebimento (a Ana responde a partir dele) */}
            <div className="space-y-3 rounded-lg border border-green-100 bg-green-50/40 p-3">
              <p className="text-sm font-medium text-gray-700">
                Receber mensagens
              </p>
              <p className="text-xs text-gray-500">
                Para que as mensagens dos clientes cheguem até a Ana, cadastre a
                URL abaixo como <span className="font-medium">webhook</span> no painel {nomeProvedor}
                {waProvedor === "funiux" && <> (Conexões → Destino → &quot;Este CRM e outro sistema&quot;)</>}.
              </p>

              <div className="space-y-1.5">
                <Label>URL do webhook</Label>
                <div className="flex gap-2">
                  <Input readOnly value={webhookUrl} className="font-mono text-xs" />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (webhookUrl && navigator.clipboard) {
                        navigator.clipboard.writeText(webhookUrl);
                        setCopiedWebhook(true);
                        setTimeout(() => setCopiedWebhook(false), 2000);
                      }
                    }}
                  >
                    {copiedWebhook ? "Copiado!" : "Copiar"}
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="datafyWebhookSecret">Chave de assinatura do webhook (whsec)</Label>
                <div className="relative">
                  <Input
                    id="datafyWebhookSecret"
                    type={showWebhookSecret ? "text" : "password"}
                    placeholder="whsec_..."
                    value={datafyWebhookSecret}
                    onChange={(e) => setDatafyWebhookSecret(e.target.value)}
                    autoComplete="off"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWebhookSecret(!showWebhookSecret)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    {showWebhookSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="text-xs text-gray-400">
                  Com a chave preenchida, o sistema recusa mensagens que não vieram do
                  provedor. Recomendado.
                </p>
              </div>
            </div>

            {errorZapi && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">{errorZapi}</p>
            )}

            {testResultZapi && (
              <div
                className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${
                  testResultZapi.ok
                    ? "border border-green-200 bg-green-50 text-green-700"
                    : "border border-amber-200 bg-amber-50 text-amber-700"
                }`}
              >
                {testResultZapi.ok
                  ? <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                <span>{testResultZapi.msg}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={loadingZapi}>
                {loadingZapi ? "Salvando..." : "Salvar WhatsApp"}
              </Button>
              {zapiConfigured && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={testingZapi}
                  onClick={testZapi}
                >
                  {testingZapi ? (
                    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Testando...</>
                  ) : (
                    "Testar conexão"
                  )}
                </Button>
              )}
              {successZapi && (
                <span className="flex items-center gap-1 text-sm text-green-600">
                  <CheckCircle className="h-4 w-4" />
                  Salvo com sucesso!
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
