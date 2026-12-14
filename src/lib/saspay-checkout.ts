import { prisma } from "./prisma";
import { activateSubscriptionForPayment } from "./payments";
import {
  fetchSaspayCheckoutStatus,
  fetchSaspayPayment,
  parseSaspayAmount,
  resolvePaymentMethodFromSaspay,
  SASPAY_CHECKOUT_CLOSED_STATUSES,
} from "./saspay";
import type { PaymentCheckout } from "@/generated/prisma/client";

export type SaspaySyncResult = {
  status: "approved" | "pending" | "rejected";
  /** Transaction SasPay associée à la session (null tant que le client n'a pas tenté de payer). */
  transactionId: string | null;
};

/** Sessions encore ouvertes relues par un webhook qu'on ne sait pas rattacher (fenêtre et plafond, limite 300 req/min). */
const RECONCILE_WINDOW_MS = 48 * 60 * 60 * 1000;
const RECONCILE_MAX_SESSIONS = 20;

/**
 * Relit chez SasPay l'état d'une session de checkout et livre l'abonnement si — et seulement si — la
 * transaction associée est `SUCCESS` (GET /payments/{id}/verify/). Idempotent : appelé par le polling du
 * client, par le webhook et par le script de rattrapage, il ne crée jamais deux abonnements.
 *
 * Une transaction échouée n'est pas un échec de session : le client peut réessayer sur la page hébergée
 * tant qu'elle n'a pas expiré. Seules EXPIRED / CANCELLED sont donc terminales côté échec.
 */
export async function syncSaspayCheckout(
  checkout: PaymentCheckout,
  secretKey: string,
  subscriptionDays: number,
): Promise<SaspaySyncResult> {
  if (checkout.status === "PAID") return { status: "approved", transactionId: checkout.transactionId };

  const session = await fetchSaspayCheckoutStatus(secretKey, checkout.externalId);
  const sessionStatus = (session.status ?? "").toUpperCase();
  const transactionId = session.transaction_id || null;

  if (transactionId) {
    const payment = await fetchSaspayPayment(secretKey, transactionId);
    if ((payment.status ?? "").toUpperCase() === "SUCCESS") {
      await deliver(checkout, transactionId, {
        amount: parseSaspayAmount(payment.requested_amount) ?? checkout.amount,
        network: payment.network,
        subscriptionDays,
      });
      return { status: "approved", transactionId };
    }
    if (transactionId !== checkout.transactionId) {
      await prisma.paymentCheckout.update({ where: { id: checkout.id }, data: { transactionId } });
    }
  }

  if (SASPAY_CHECKOUT_CLOSED_STATUSES.has(sessionStatus)) {
    await prisma.paymentCheckout.updateMany({
      where: { id: checkout.id, status: "PENDING" },
      data: { status: sessionStatus },
    });
    return { status: "rejected", transactionId };
  }

  // PAID sans transaction SUCCESS (état transitoire) ou PENDING : rien à livrer pour l'instant
  return { status: "pending", transactionId };
}

/**
 * Passe la session à PAID et crée l'abonnement dans la même transaction : le verrou de ligne posé par
 * l'update empêche le polling et le webhook concurrents de livrer deux fois.
 */
async function deliver(
  checkout: PaymentCheckout,
  paymentId: string,
  info: { amount: number; network?: string | null; subscriptionDays: number },
) {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.paymentCheckout.updateMany({
      where: { id: checkout.id, status: { not: "PAID" } },
      data: { status: "PAID", transactionId: paymentId, paidAt: new Date() },
    });
    if (claimed.count === 0) return;
    await activateSubscriptionForPayment(
      {
        userId: checkout.userId,
        paymentId,
        amount: info.amount,
        paymentMethod: resolvePaymentMethodFromSaspay(info.network),
        subscriptionDays: info.subscriptionDays,
      },
      tx,
    );
  });
  console.info(`[saspay] abonnement activé pour ${checkout.userId} (transaction ${paymentId})`);
}

/**
 * Webhook `transaction.*` : son `data` ne contient ni nos métadonnées ni l'id de session. On essaie d'abord
 * la session déjà rattachée à cette transaction, sinon on relit les sessions SasPay encore ouvertes.
 * Renvoie true si une session correspondant à la transaction a été trouvée.
 */
export async function reconcileSaspayTransaction(
  transactionId: string | null,
  secretKey: string,
  subscriptionDays: number,
): Promise<boolean> {
  if (transactionId) {
    const linked = await prisma.paymentCheckout.findFirst({ where: { provider: "saspay", transactionId } });
    if (linked) {
      await syncSaspayCheckout(linked, secretKey, subscriptionDays);
      return true;
    }
  }

  const open = await prisma.paymentCheckout.findMany({
    where: { provider: "saspay", status: "PENDING", createdAt: { gte: new Date(Date.now() - RECONCILE_WINDOW_MS) } },
    orderBy: { createdAt: "desc" },
    take: RECONCILE_MAX_SESSIONS,
  });

  let matched = false;
  for (const checkout of open) {
    try {
      const result = await syncSaspayCheckout(checkout, secretKey, subscriptionDays);
      if (transactionId && result.transactionId === transactionId) matched = true;
    } catch {
      // Déjà journalisé par saspayRequest ; on continue avec les autres sessions
    }
  }
  return matched;
}
