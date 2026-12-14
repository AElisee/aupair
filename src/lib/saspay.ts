import { createHmac, timingSafeEqual } from "crypto";

/**
 * SasPay — API REST unique, authentifiée par `Authorization: Bearer sk_...`.
 * L'environnement est choisi par l'URL de base (les comptes sandbox et live sont deux bases séparées) :
 * on la déduit du préfixe de la clé pour qu'une clé de test ne parte jamais vers l'API de production.
 */
const SASPAY_BASE_URLS = {
  sandbox: "https://sandbox-api.saspay.me/api/v1",
  live: "https://api.saspay.me/api/v1",
} as const;

export type SaspayEnvironment = keyof typeof SASPAY_BASE_URLS;

export const SASPAY_KEY_PATTERN = /^sk_(test|live)_\S+$/;

export function saspayEnvironmentFromKey(secretKey: string | null | undefined): SaspayEnvironment | null {
  if (!secretKey) return null;
  if (secretKey.startsWith("sk_live_")) return "live";
  if (secretKey.startsWith("sk_test_")) return "sandbox";
  return null;
}

export class SaspayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "SaspayError";
  }
}

/**
 * Les exemples de la doc montrent tantôt l'enveloppe `{ success, data, code }`, tantôt l'objet à plat :
 * on accepte les deux.
 */
function unwrap<T>(json: unknown): T | null {
  if (!json || typeof json !== "object") return null;
  const obj = json as Record<string, unknown>;
  if (obj.success === true && obj.data && typeof obj.data === "object") return obj.data as T;
  return obj as T;
}

/** Message lisible pour les logs serveur, quelle que soit la forme d'erreur (métier, validation par champ…). */
function errorInfo(json: unknown): { message: string; code: string | null } {
  if (!json || typeof json !== "object") return { message: "réponse invalide", code: null };
  const obj = json as Record<string, unknown>;
  const err = (obj.error && typeof obj.error === "object" ? obj.error : obj) as Record<string, unknown>;
  if (typeof err.message === "string") {
    return { message: err.message, code: typeof err.code === "string" ? err.code : null };
  }
  return { message: JSON.stringify(err).slice(0, 500), code: null };
}

async function saspayRequest<T>(secretKey: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const env = saspayEnvironmentFromKey(secretKey);
  if (!env) throw new SaspayError("Clé API SasPay invalide (préfixe sk_test_ ou sk_live_ attendu).", 0, "invalid_key");

  const res = await fetch(`${SASPAY_BASE_URLS[env]}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);

  if (!res.ok || (json as { success?: unknown } | null)?.success === false) {
    const { message, code } = errorInfo(json);
    // Jamais la clé dans les logs : seulement la route, le code HTTP et le message SasPay
    console.error(`[saspay] ${method} ${path} refusé (${res.status}${code ? ` ${code}` : ""}) : ${message}`);
    throw new SaspayError(message, res.status, code);
  }

  const data = unwrap<T>(json);
  if (!data) throw new SaspayError("Réponse SasPay vide.", res.status, null);
  return data;
}

/** Montants SasPay : chaînes décimales ("20800.00"), jamais de flottant. */
export function toSaspayAmount(amount: number): string {
  return (Math.round(amount * 100) / 100).toFixed(2);
}

export function parseSaspayAmount(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Tarifs et réseaux du compte (authentifié) : sert à vérifier qu'une clé est valide pour l'environnement. */
export function fetchSaspayRates(secretKey: string) {
  return saspayRequest<unknown>(secretKey, "GET", "/pricing/my-rates/");
}

// ─── Checkout hébergé ────────────────────────────────────────────────────────

export interface SaspayCheckoutSession {
  id: string;
  slug?: string;
  checkout_url: string;
  status?: string;
}

export function createSaspayCheckoutSession(
  secretKey: string,
  params: {
    amount: number;
    currency: "XOF";
    description: string;
    customerEmail: string;
    customerName: string;
    returnUrl: string;
    expiresAt: Date;
    metadata?: Record<string, string>;
  },
) {
  // Pas d'Idempotency-Key : non pris en charge sur cette route, et une session ne déplace aucun argent tant
  // qu'elle n'est pas payée. Nos métadonnées ne sont pas renvoyées par SasPay : le lien session → utilisateur
  // est gardé dans la table PaymentCheckout.
  return saspayRequest<SaspayCheckoutSession>(secretKey, "POST", "/checkout-sessions/", {
    amount: toSaspayAmount(params.amount),
    currency: params.currency,
    description: params.description,
    customer_email: params.customerEmail,
    customer_name: params.customerName,
    return_url: params.returnUrl,
    expires_at: params.expiresAt.toISOString(),
    ...(params.metadata ? { metadata: params.metadata } : {}),
  });
}

/** Statuts d'une session : PENDING, PAID, EXPIRED, CANCELLED. */
export interface SaspayCheckoutStatus {
  id: string;
  status: string;
  transaction_id?: string | null;
  transaction_status?: string | null;
  transaction_reference?: string | null;
}

export function fetchSaspayCheckoutStatus(secretKey: string, sessionId: string) {
  return saspayRequest<SaspayCheckoutStatus>(
    secretKey,
    "GET",
    `/checkout-sessions/${encodeURIComponent(sessionId)}/status/`,
  );
}

export const SASPAY_CHECKOUT_CLOSED_STATUSES = new Set(["EXPIRED", "CANCELLED"]);

// ─── Vérification d'une transaction ─────────────────────────────────────────

/** Seul `SUCCESS` autorise la livraison ; `PENDING` = attendre ; tout le reste est un échec. */
export interface SaspayPayment {
  id: string;
  reference?: string;
  status: string;
  network?: string | null;
  requested_amount?: string | null;
  debited_amount?: string | null;
  net_amount?: string | null;
  currency?: string | null;
}

export function fetchSaspayPayment(secretKey: string, paymentId: string) {
  return saspayRequest<SaspayPayment>(secretKey, "GET", `/payments/${encodeURIComponent(paymentId)}/verify/`);
}

/**
 * MOBILE_MONEY vs CARD à partir du réseau utilisé (`mtn_bj`, `wave_sn`, `card`…). Un réseau absent
 * reste générique ("SASPAY") plutôt que deviné.
 */
export function resolvePaymentMethodFromSaspay(network: string | null | undefined): "MOBILE_MONEY" | "CARD" | "SASPAY" {
  if (!network) return "SASPAY";
  return /card|carte|visa|master/i.test(network) ? "CARD" : "MOBILE_MONEY";
}

// ─── Webhooks ────────────────────────────────────────────────────────────────

/**
 * `X-Webhook-Signature` = HMAC-SHA256 hexadécimal (minuscules) de `${X-Webhook-Timestamp}.${corps brut}`
 * avec le `signing_secret` ; rejet au-delà de 5 minutes d'écart (anti-rejeu). Toujours le corps brut reçu.
 */
export function verifySaspaySignature(
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || !timestampHeader) return false;
  const timestamp = Number(timestampHeader);
  if (!Number.isInteger(timestamp)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > toleranceSeconds) return false;

  const expected = createHmac("sha256", secret).update(`${timestampHeader}.${rawBody}`, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader.trim().toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface SaspayWebhookEvent {
  event: string;
  data?: { id?: string; reference?: string; status?: string; [key: string]: unknown } | null;
}
