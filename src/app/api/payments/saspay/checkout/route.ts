import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getAppSettings } from "@/lib/settings";
import { createSaspayCheckoutSession, SaspayError } from "@/lib/saspay";

/** Durée de validité de la page de paiement hébergée : au-delà, le client relance un paiement. */
const CHECKOUT_TTL_MS = 60 * 60 * 1000;

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }

  const settings = await getAppSettings();
  if (!settings.saspaySecretKey) {
    return NextResponse.json({ error: "Le paiement n'est pas encore configuré." }, { status: 503 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { email: true, name: true, auPairProfile: { select: { firstName: true, lastName: true } } },
  });
  if (!user) {
    return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  }
  const profile = user.auPairProfile;
  const customerName = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || user.name || "Au pair";

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? new URL(req.url).origin;
  // SasPay ne ramène sur return_url qu'après un paiement réussi ; l'échec est détecté par le polling.
  const returnUrl = `${baseUrl}/dashboard/au-pair/abonnement?payment=return`;

  try {
    const checkout = await createSaspayCheckoutSession(settings.saspaySecretKey, {
      amount: settings.subscriptionPriceXof,
      currency: "XOF",
      description: `Abonnement AuPair A.EU (${settings.subscriptionDays} jours)`,
      customerEmail: user.email,
      customerName,
      returnUrl,
      expiresAt: new Date(Date.now() + CHECKOUT_TTL_MS),
      metadata: { user_id: session.user.id },
    });
    if (!checkout.id || !checkout.checkout_url) {
      console.error("[saspay] session de checkout créée sans id ou checkout_url");
      return NextResponse.json({ error: "Impossible d'initier le paiement." }, { status: 502 });
    }

    // SasPay ne renvoie pas nos métadonnées : c'est cette ligne qui relie la session à l'au pair
    await prisma.paymentCheckout.create({
      data: {
        provider: "saspay",
        externalId: checkout.id,
        userId: session.user.id,
        amount: settings.subscriptionPriceXof,
        currency: "XOF",
      },
    });

    return NextResponse.json({ provider: "saspay", transactionId: checkout.id, checkoutUrl: checkout.checkout_url });
  } catch (err) {
    if (err instanceof SaspayError && err.status === 429) {
      return NextResponse.json({ error: "Trop de demandes de paiement, réessayez dans une minute." }, { status: 429 });
    }
    return NextResponse.json({ error: "Impossible d'initier le paiement." }, { status: 502 });
  }
}
