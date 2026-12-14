import { prisma } from "./prisma";
import {
  LANGUAGES,
  EDUCATION_LEVELS,
  DURATIONS,
  REPORT_REASONS,
  SUBSCRIPTION_PRICE_EUR,
  SUBSCRIPTION_PRICE_XOF,
  SUBSCRIPTION_DAYS,
  SUBSCRIPTION_FEATURES,
} from "./constants";

const SETTINGS_ID = "default";

const DEFAULT_SETTINGS = {
  languages: LANGUAGES,
  educationLevels: EDUCATION_LEVELS,
  durations: DURATIONS,
  reportReasons: REPORT_REASONS,
  subscriptionPriceEur: SUBSCRIPTION_PRICE_EUR,
  subscriptionPriceXof: SUBSCRIPTION_PRICE_XOF,
  subscriptionDays: SUBSCRIPTION_DAYS,
  subscriptionFeatures: SUBSCRIPTION_FEATURES,
  heroImageUrl: "/jeune_aupair.png",
  notifyProfileViewEnabled: true,
  notifyWeeklyViewsDigestEnabled: true,
  resendApiKey: null as string | null,
  emailFrom: null as string | null,
  fedapayPublicKey: null as string | null,
  fedapaySecretKey: null as string | null,
  fedapayWebhookSecret: null as string | null,
  fedapayEnvironment: "sandbox" as string,
  geniuspayPublicKey: null as string | null,
  geniuspaySecretKey: null as string | null,
  geniuspayWebhookSecret: null as string | null,
  saspaySecretKey: null as string | null,
  saspayWebhookSecret: null as string | null,
  paymentProvider: "fedapay" as string,
  instagramUrl: null as string | null,
  tiktokUrl: null as string | null,
  facebookUrl: null as string | null,
  instagramEnabled: true,
  tiktokEnabled: true,
  facebookEnabled: true,
};

/** Récupère les constantes éditables (crée la ligne avec les valeurs par défaut si elle n'existe pas encore). */
export async function getAppSettings() {
  return prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID, ...DEFAULT_SETTINGS },
  });
}

export interface AppSettingsInput {
  languages?: string[];
  educationLevels?: string[];
  durations?: string[];
  reportReasons?: string[];
  subscriptionPriceEur?: number;
  subscriptionPriceXof?: number;
  subscriptionDays?: number;
  subscriptionFeatures?: string[];
  heroImageUrl?: string;
  notifyProfileViewEnabled?: boolean;
  notifyWeeklyViewsDigestEnabled?: boolean;
  resendApiKey?: string | null;
  emailFrom?: string | null;
  fedapayPublicKey?: string | null;
  fedapaySecretKey?: string | null;
  fedapayWebhookSecret?: string | null;
  fedapayEnvironment?: string;
  geniuspayPublicKey?: string | null;
  geniuspaySecretKey?: string | null;
  geniuspayWebhookSecret?: string | null;
  saspaySecretKey?: string | null;
  saspayWebhookSecret?: string | null;
  paymentProvider?: string;
  instagramUrl?: string | null;
  tiktokUrl?: string | null;
  facebookUrl?: string | null;
  instagramEnabled?: boolean;
  tiktokEnabled?: boolean;
  facebookEnabled?: boolean;
}

export async function updateAppSettings(data: AppSettingsInput) {
  return prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: data,
    create: { id: SETTINGS_ID, ...DEFAULT_SETTINGS, ...data },
  });
}
