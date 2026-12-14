import { CreditCard, Smartphone, Wallet, type LucideIcon } from "lucide-react";
import { BLUE, INDIGO, TEAL } from "@/components/admin/AdminUI";

export type PaymentProvider = "fedapay" | "geniuspay" | "saspay";

export const PROVIDER_NAMES: Record<PaymentProvider, string> = { fedapay: "FedaPay", geniuspay: "GeniusPay", saspay: "SasPay" };

export const PROVIDERS = Object.keys(PROVIDER_NAMES) as PaymentProvider[];

/** Icône et couleur de charte de chaque agrégateur dans le back-office */
export const PROVIDER_STYLES: Record<PaymentProvider, { icon: LucideIcon; color: string }> = {
  fedapay: { icon: Smartphone, color: BLUE },
  geniuspay: { icon: Wallet, color: TEAL },
  saspay: { icon: CreditCard, color: INDIGO },
};

/** Clés enregistrées pour chaque agrégateur (champ `${provider}${suffixe}` dans AppSettings). */
export type ProviderKey = "PublicKey" | "SecretKey" | "WebhookSecret";

export const PROVIDER_KEYS: Record<PaymentProvider, ProviderKey[]> = {
  fedapay: ["PublicKey", "SecretKey", "WebhookSecret"],
  geniuspay: ["PublicKey", "SecretKey", "WebhookSecret"],
  // SasPay : une seule clé API (Bearer sk_…) + le signing_secret du webhook
  saspay: ["SecretKey", "WebhookSecret"],
};

/** Clés sans lesquelles l'agrégateur ne peut pas encaisser (le webhook est un complément). */
const REQUIRED_KEYS: Record<PaymentProvider, ProviderKey[]> = {
  fedapay: ["PublicKey", "SecretKey"],
  geniuspay: ["PublicKey", "SecretKey"],
  saspay: ["SecretKey"],
};

/** Champs de `settings` renvoyés par /api/admin/constants utilisés par la page Moyens de paiement. */
export interface PaymentSettings {
  paymentProvider: PaymentProvider;
  fedapayPublicKeyConfigured: boolean;
  fedapaySecretKeyConfigured: boolean;
  fedapayWebhookSecretConfigured: boolean;
  fedapayEnvironment: string;
  geniuspayPublicKeyConfigured: boolean;
  geniuspaySecretKeyConfigured: boolean;
  geniuspayWebhookSecretConfigured: boolean;
  geniuspayEnvironment: "sandbox" | "live" | null;
  saspaySecretKeyConfigured: boolean;
  saspayWebhookSecretConfigured: boolean;
  saspayEnvironment: "sandbox" | "live" | null;
}

export function isKeyConfigured(settings: PaymentSettings, provider: PaymentProvider, key: ProviderKey): boolean {
  return (settings as unknown as Record<string, unknown>)[`${provider}${key}Configured`] === true;
}

export function isProviderConfigured(settings: PaymentSettings, provider: PaymentProvider): boolean {
  return REQUIRED_KEYS[provider].every((key) => isKeyConfigured(settings, provider, key));
}

/** Environnement effectif : choisi par l'admin pour FedaPay, déduit des clés pour GeniusPay et SasPay (null = inconnu). */
export function providerEnvironment(settings: PaymentSettings, provider: PaymentProvider): "sandbox" | "live" | null {
  switch (provider) {
    case "fedapay":
      return settings.fedapayEnvironment === "live" ? "live" : "sandbox";
    case "geniuspay":
      return settings.geniuspayPublicKeyConfigured ? settings.geniuspayEnvironment : null;
    case "saspay":
      return settings.saspaySecretKeyConfigured ? settings.saspayEnvironment : null;
  }
}
