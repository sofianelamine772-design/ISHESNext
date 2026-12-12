import { conversionValueEuros, isCheckoutSessionId } from '@/lib/checkout-conversion';

describe('conversion « Achat formation »', () => {
  it('paiement en une fois : montant payé', () => {
    expect(conversionValueEuros({ payment_status: 'paid', amount_total: 34900, currency: 'eur' })).toBe(349);
  });

  it('paiement en plusieurs fois : montant total de la formation', () => {
    expect(
      conversionValueEuros({
        payment_status: 'paid',
        amount_total: 11980,
        currency: 'eur',
        metadata: { installments_total: '5', installment_amount_cents: '11980' },
      }),
    ).toBe(599);
  });

  it('session non payée ou gratuite : pas de conversion', () => {
    expect(conversionValueEuros({ payment_status: 'unpaid', amount_total: 34900, currency: 'eur' })).toBeNull();
    expect(conversionValueEuros({ payment_status: 'paid', amount_total: 0, currency: 'eur' })).toBeNull();
    expect(conversionValueEuros({ payment_status: 'paid', amount_total: 100, currency: 'usd' })).toBeNull();
  });

  it('valide le format des identifiants de session', () => {
    expect(isCheckoutSessionId('cs_live_a1B2c3D4e5F6g7')).toBe(true);
    expect(isCheckoutSessionId('free_123')).toBe(false);
    expect(isCheckoutSessionId('cs_live_../../etc')).toBe(false);
    expect(isCheckoutSessionId(null)).toBe(false);
  });
});
