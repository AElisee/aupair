import { prisma } from "./prisma";
import type { PaymentMethod, Prisma, SubscriptionStatus } from "@/generated/prisma/client";

export const PAYMENT_PROVIDERS = ["fedapay", "geniuspay", "saspay"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export function isPaymentProvider(value: unknown): value is PaymentProvider {
  return typeof value === "string" && (PAYMENT_PROVIDERS as readonly string[]).includes(value);
}

/** Agrégateur actif pour les nouveaux paiements ; une valeur inconnue en base retombe sur FedaPay. */
export function resolveActiveProvider(value: string | null | undefined): PaymentProvider {
  return isPaymentProvider(value) ? value : "fedapay";
}

type SettingsWithKeys = {
  fedapayPublicKey: string | null;
  fedapaySecretKey: string | null;
  geniuspayPublicKey: string | null;
  geniuspaySecretKey: string | null;
  saspaySecretKey: string | null;
};

/** Un agrégateur ne peut être activé que si ses clés API sont renseignées (SasPay n'a qu'une clé secrète). */
export function isProviderConfigured(provider: PaymentProvider, settings: SettingsWithKeys) {
  switch (provider) {
    case "fedapay":
      return !!settings.fedapayPublicKey && !!settings.fedapaySecretKey;
    case "geniuspay":
      return !!settings.geniuspayPublicKey && !!settings.geniuspaySecretKey;
    case "saspay":
      return !!settings.saspaySecretKey;
  }
}

/** Rien ne bascule le statut en base à l'échéance : un abonnement "ACTIVE" dont la date est passée est expiré. */
export function effectiveSubscriptionStatus(
  s: { status: SubscriptionStatus; expiresAt: Date },
  now: Date = new Date(),
): SubscriptionStatus {
  return s.status === "ACTIVE" && s.expiresAt <= now ? "EXPIRED" : s.status;
}

/**
 * Crée l'abonnement lié à un paiement confirmé — idempotent sur `paymentId` (verify et webhook peuvent arriver
 * tous les deux). `db` permet de l'appeler dans une transaction Prisma.
 */
export async function activateSubscriptionForPayment(
  params: {
    userId: string;
    paymentId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    subscriptionDays: number;
  },
  db: Prisma.TransactionClient = prisma,
) {
  const existing = await db.subscription.findFirst({ where: { paymentId: params.paymentId } });
  if (existing) return existing;

  const now = new Date();
  return db.subscription.create({
    data: {
      userId: params.userId,
      status: "ACTIVE",
      amount: params.amount,
      currency: "XOF",
      paymentMethod: params.paymentMethod,
      paymentId: params.paymentId,
      startsAt: now,
      expiresAt: new Date(now.getTime() + params.subscriptionDays * 24 * 60 * 60 * 1000),
    },
  });
}

/**
 * Révoque l'abonnement lié à un paiement remboursé : le statut passe à REFUNDED, ce qui coupe l'accès
 * (les contrôles exigent ACTIVE). Idempotent — seul un abonnement encore ACTIVE est modifié.
 */
export async function revokeSubscriptionForRefund(paymentId: string) {
  return prisma.subscription.updateMany({
    where: { paymentId, status: "ACTIVE" },
    data: { status: "REFUNDED" },
  });
}
