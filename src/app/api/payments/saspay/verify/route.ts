import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getAppSettings } from "@/lib/settings";
import { syncSaspayCheckout } from "@/lib/saspay-checkout";
import { SaspayError } from "@/lib/saspay";

/** Polling du client : `transactionId` est l'id de la session de checkout SasPay renvoyé par /checkout. */
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const sessionId: unknown = body?.transactionId;
  if (typeof sessionId !== "string" || !sessionId) {
    return NextResponse.json({ error: "Identifiant de transaction manquant." }, { status: 400 });
  }

  // Reste fonctionnel même si SasPay n'est plus l'agrégateur actif : un paiement déjà initié doit pouvoir aboutir.
  const settings = await getAppSettings();
  if (!settings.saspaySecretKey) {
    return NextResponse.json({ error: "Le paiement n'est pas configuré." }, { status: 503 });
  }

  const checkout = await prisma.paymentCheckout.findUnique({ where: { externalId: sessionId } });
  if (!checkout || checkout.provider !== "saspay" || checkout.userId !== session.user.id) {
    return NextResponse.json({ error: "Référence invalide." }, { status: 403 });
  }

  try {
    const { status } = await syncSaspayCheckout(checkout, settings.saspaySecretKey, settings.subscriptionDays);
    if (status === "rejected") {
      return NextResponse.json({ status: "rejected", error: "Le paiement a échoué ou a été annulé." }, { status: 402 });
    }
    if (status === "pending") return NextResponse.json({ status: "pending" });
    return NextResponse.json({ status: "approved", success: true });
  } catch (err) {
    // Limite de débit SasPay : le client continue simplement son polling
    if (err instanceof SaspayError && err.status === 429) return NextResponse.json({ status: "pending" });
    return NextResponse.json({ error: "Impossible de vérifier le paiement." }, { status: 502 });
  }
}
