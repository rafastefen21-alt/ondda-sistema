/**
 * Webhook do WhatsApp (FUNIUX, Datafy ou Meta): mesmo tratamento de
 * /api/webhooks/datafy, com um nome que não depende do provedor.
 */
export { GET, POST } from "../datafy/route";

export const runtime = "nodejs";
export const maxDuration = 60;
