/**
 * Outils SasPay en ligne de commande (clés lues dans AppSettings, comme l'application).
 *
 *   npx tsx scripts/saspay.ts check                     # vérifie la clé API (GET /pricing/my-rates/) et l'environnement
 *   npx tsx scripts/saspay.ts reconcile                 # simulation : état des sessions de checkout non payées
 *   npx tsx scripts/saspay.ts reconcile --apply         # livre les abonnements des sessions payées (webhook perdu…)
 *   … --prod                                            # base de prod (.env.production) au lieu de .env
 *
 * Le rattrapage utilise exactement la même logique que le polling et le webhook (syncSaspayCheckout) :
 * seul un statut SUCCESS relu chez SasPay livre un abonnement, une seule fois.
 */
import { loadEnvConfig } from "@next/env";

const [command, ...rest] = process.argv.slice(2);
const args = new Set(rest);
const PROD = args.has("--prod");
const APPLY = args.has("--apply");

if (PROD) process.loadEnvFile(".env.production");
else loadEnvConfig(process.cwd(), true);

async function main() {
  // Imports dynamiques : le client Prisma doit être créé après le chargement de DATABASE_URL.
  const { prisma } = await import("../src/lib/prisma");
  const { getAppSettings } = await import("../src/lib/settings");
  const saspay = await import("../src/lib/saspay");
  const { syncSaspayCheckout } = await import("../src/lib/saspay-checkout");

  const settings = await getAppSettings();
  const key = settings.saspaySecretKey;
  if (!key) throw new Error("Clé API SasPay absente (Admin → Paramètres → Moyens de paiement → SasPay).");
  const env = saspay.saspayEnvironmentFromKey(key);

  if (command === "check") {
    console.log(`Base : ${PROD ? "PROD" : "dev"}`);
    console.log(`Environnement SasPay : ${env ?? "préfixe de clé inconnu"}`);
    console.log(`Secret de webhook : ${settings.saspayWebhookSecret ? "configuré" : "MANQUANT"}`);
    console.log(`Agrégateur actif : ${settings.paymentProvider}`);
    await saspay.fetchSaspayRates(key);
    console.log("Clé API : OK (GET /pricing/my-rates/ accepté)");
  } else if (command === "reconcile") {
    const open = await prisma.paymentCheckout.findMany({
      where: { provider: "saspay", status: "PENDING" },
      orderBy: { createdAt: "asc" },
    });
    console.log(`${open.length} session(s) SasPay non payée(s). Mode : ${APPLY ? "APPLY" : "simulation"}`);
    for (const checkout of open) {
      try {
        if (APPLY) {
          const { status } = await syncSaspayCheckout(checkout, key, settings.subscriptionDays);
          console.log(`  ${checkout.externalId} (${checkout.userId}) → ${status}`);
        } else {
          const s = await saspay.fetchSaspayCheckoutStatus(key, checkout.externalId);
          console.log(`  ${checkout.externalId} (${checkout.userId}) → session ${s.status}, transaction ${s.transaction_id ?? "-"} ${s.transaction_status ?? ""}`);
        }
      } catch (err) {
        console.warn(`  ${checkout.externalId} : ${(err as Error).message}`);
      }
    }
  } else {
    console.log("Usage : npx tsx scripts/saspay.ts check|reconcile [--apply] [--prod]");
  }
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
