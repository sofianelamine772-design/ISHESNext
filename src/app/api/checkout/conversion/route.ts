import { NextResponse } from 'next/server';
import { getStripeClient, isPresentielStripeConfigured, type StripeAccountId } from '@/lib/stripe-accounts';
import { conversionValueEuros, isCheckoutSessionId } from '@/lib/checkout-conversion';

export const dynamic = 'force-dynamic';

/**
 * Montant d'une session Stripe payée, pour la conversion Google Ads « Achat formation ».
 * Ne renvoie que { paid, value, currency } : aucune donnée personnelle.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sessionId = searchParams.get('session_id');
  if (!isCheckoutSessionId(sessionId)) {
    return NextResponse.json({ paid: false }, { status: 400 });
  }

  const hinted = searchParams.get('acct');
  const accounts: StripeAccountId[] =
    hinted === 'presentiel' ? ['presentiel', 'distanciel'] : ['distanciel', 'presentiel'];

  for (const account of accounts) {
    if (account === 'presentiel' && !isPresentielStripeConfigured()) continue;
    try {
      const session = await getStripeClient(account).checkout.sessions.retrieve(sessionId);
      const value = conversionValueEuros(session);
      return NextResponse.json(
        value === null ? { paid: false } : { paid: true, value, currency: 'EUR' },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch {
      // Session inconnue sur ce compte : on essaie l'autre.
    }
  }
  return NextResponse.json({ paid: false }, { status: 404 });
}
