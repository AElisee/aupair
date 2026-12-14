import { NextResponse } from "next/server";
import { getAppSettings } from "@/lib/settings";
import { verifySaspaySignature, type SaspayWebhookEvent } from "@/lib/saspay";
import { reconcileSaspayTransaction } from "@/lib/saspay-checkout";

/** Réponse non-2xx : SasPay renvoie l'événement (immédiat, +30 s, +5 min, +30 min, +2 h). */
function retryLater(message: string) {
  return NextResponse.json({ error: message }, { status: 503 });
}

/** Nom de l'événement, lu dans le corps puis dans l'en-tête ; "" si absent ou corps illisible. */
function peekEventName(rawBody: string, req: Request): string {
  try {
    const parsed = JSON.parse(rawBody) as { event?: unknown };
    if (typeof parsed?.event === "string") return parsed.event;
  } catch {
    // corps vide ou non JSON (appel de test)
  }
  return req.headers.get("x-webhook-event") ?? "";
}

/**
 * Appel de vérification de SasPay à la création de l'endpoint : il exige une réponse 2xx, avant même
 * que le secret de signature (généré à la création) puisse être enregistré dans l'admin.
 */
export function GET() {
  return NextResponse.json({ ok: true });
}

export function HEAD() {
  return new NextResponse(null, { status: 200 });
}

/**
 * Webhook SasPay. Le payload ne sert que de déclencheur : on ne lui fait jamais confiance pour livrer,
 * le statut est relu auprès de l'API (session de checkout puis /payments/{id}/verify/) avant toute écriture.
 */
export async function POST(req: Request) {
  // Signature calculée sur le corps brut, jamais sur une re-sérialisation
  const rawBody = await req.text();
  // Seuls les événements transaction.* déclenchent une action. Les autres (webhook.test, appel de
  // vérification à la création…) sont acquittés sans traitement, même non signés ou avant configuration.
  const isTransactionEvent = peekEventName(rawBody, req).startsWith("transaction.");

  const settings = await getAppSettings();
  if (!settings.saspayWebhookSecret || !settings.saspaySecretKey) {
    if (!isTransactionEvent) return NextResponse.json({ received: true });
    console.error("[saspay] webhook reçu mais SasPay n'est pas configuré");
    return NextResponse.json({ error: "Le paiement n'est pas configuré." }, { status: 503 });
  }

  const valid = verifySaspaySignature(
    rawBody,
    req.headers.get("x-webhook-signature"),
    req.headers.get("x-webhook-timestamp"),
    settings.saspayWebhookSecret,
  );
  if (!valid) {
    if (!isTransactionEvent) return NextResponse.json({ received: true });
    console.error("[saspay] webhook : signature invalide ou horodatage expiré");
    return NextResponse.json({ error: "Signature invalide." }, { status: 401 });
  }

  let event: SaspayWebhookEvent;
  try {
    event = JSON.parse(rawBody) as SaspayWebhookEvent;
  } catch {
    console.error("[saspay] webhook : corps JSON invalide");
    return NextResponse.json({ error: "Corps invalide." }, { status: 400 });
  }

  const eventName = typeof event.event === "string" ? event.event : req.headers.get("x-webhook-event") ?? "";
  const transactionId = typeof event.data?.id === "string" && event.data.id ? event.data.id : null;
  console.info(`[saspay] webhook ${eventName || "(sans nom)"} transaction=${transactionId ?? "(absente)"}`);

  // webhook.test, settlement.*, wallet_transfer.*… : rien à faire pour les abonnements
  if (!eventName.startsWith("transaction.")) return NextResponse.json({ received: true });

  try {
    const matched = await reconcileSaspayTransaction(transactionId, settings.saspaySecretKey, settings.subscriptionDays);
    if (!matched && eventName === "transaction.success") {
      // Succès qu'on ne sait pas encore rattacher (session pas encore liée à la transaction) : renvoi demandé
      console.warn(`[saspay] webhook transaction.success non rattaché à une session (transaction ${transactionId ?? "?"})`);
      return retryLater("Transaction non rattachée.");
    }
  } catch (err) {
    console.error("[saspay] webhook : échec du rapprochement", err);
    return retryLater("Rapprochement impossible.");
  }

  return NextResponse.json({ received: true });
}
