/** Session Stripe Checkout, réduite aux champs utiles au suivi de conversion. */
export type ConversionSession = {
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
};

/**
 * Valeur de la conversion « Achat formation », en euros.
 * - Paiement en une fois : montant réellement payé.
 * - Paiement en plusieurs fois : montant total de la formation (N × mensualité),
 *   pas seulement la première mensualité.
 * Renvoie `null` si la session n'est pas payée.
 */
export function conversionValueEuros(session: ConversionSession): number | null {
  if (session.payment_status !== 'paid') return null;
  if (session.currency && session.currency.toLowerCase() !== 'eur') return null;
  const paidCents = Number(session.amount_total ?? 0);
  const installments = Number.parseInt(session.metadata?.installments_total ?? '', 10);
  const installmentCents = Number.parseInt(session.metadata?.installment_amount_cents ?? '', 10);
  const totalCents =
    Number.isInteger(installments) && installments > 1 && Number.isInteger(installmentCents) && installmentCents > 0
      ? installments * installmentCents
      : paidCents;
  if (!Number.isFinite(totalCents) || totalCents <= 0) return null;
  return Math.round(totalCents) / 100;
}

export function isCheckoutSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(value);
}
