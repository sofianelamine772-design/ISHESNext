/// <reference types="jest" />
import {
  computeInstallmentCancelAt,
  shouldCancelSubscriptionNow,
} from '@/lib/stripe-subscription-stop';

describe('stripe-subscription-stop', () => {
  const periodStart = 1_700_000_000;
  const periodLength = 30 * 24 * 3600;
  const periodEnd = periodStart + periodLength;

  it('annule dès que N factures sont payées', () => {
    expect(shouldCancelSubscriptionNow({ installmentsTotal: 3, paidInvoiceCount: 2 })).toBe(false);
    expect(shouldCancelSubscriptionNow({ installmentsTotal: 3, paidInvoiceCount: 3 })).toBe(true);
    expect(shouldCancelSubscriptionNow({ installmentsTotal: 10, paidInvoiceCount: 10 })).toBe(true);
  });

  it('pose cancel_at à la fin de la N-ème période', () => {
    // 1/3 payée → encore 2 périodes après la courante → fin = periodEnd + 2*L
    expect(
      computeInstallmentCancelAt({
        installmentsTotal: 3,
        paidInvoiceCount: 1,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
      }),
    ).toBe(periodEnd + 2 * periodLength);

    // 2/3 → fin = periodEnd + 1*L
    expect(
      computeInstallmentCancelAt({
        installmentsTotal: 3,
        paidInvoiceCount: 2,
        currentPeriodStart: periodStart + periodLength,
        currentPeriodEnd: periodEnd + periodLength,
      }),
    ).toBe(periodEnd + periodLength + 1 * periodLength);
  });
});

import {
  addBillingMonths,
  computeInstallmentStopAt,
  enforceInstallmentStop,
  INSTALLMENT_STOP_MARGIN_SECONDS,
  isPaidInstallmentInvoice,
} from '@/lib/stripe-subscription-stop';

const utc = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const MARGIN = INSTALLMENT_STOP_MARGIN_SECONDS;

describe('mois calendaires (comme Stripe)', () => {
  it('même jour et même heure, ramené au dernier jour des mois courts', () => {
    const a = utc('2026-01-31T10:00:00Z');
    expect(addBillingMonths(a, 1)).toBe(utc('2026-02-28T10:00:00Z'));
    expect(addBillingMonths(a, 2)).toBe(utc('2026-03-31T10:00:00Z'));
    expect(addBillingMonths(a, 3)).toBe(utc('2026-04-30T10:00:00Z'));
    expect(addBillingMonths(a, 13)).toBe(utc('2027-02-28T10:00:00Z'));
    expect(addBillingMonths(utc('2027-11-15T08:30:00Z'), 3)).toBe(utc('2028-02-15T08:30:00Z'));
  });
});

describe("date d'arrêt : jamais une mensualité de trop, jamais une en moins", () => {
  const anchor = utc('2026-01-31T10:00:00Z');
  // Prélèvements prévus : 31 janv. (#1), 28 févr. (#2), 31 mars (#3) — le 30 avril (#4) ne doit jamais avoir lieu.
  const p1 = { currentPeriodStart: anchor, currentPeriodEnd: addBillingMonths(anchor, 1) };
  const p2 = { currentPeriodStart: addBillingMonths(anchor, 1), currentPeriodEnd: addBillingMonths(anchor, 2) };
  const p3 = { currentPeriodStart: addBillingMonths(anchor, 2), currentPeriodEnd: addBillingMonths(anchor, 3) };
  const forbidden = utc('2026-04-30T10:00:00Z');

  it('3 fois : arrêt juste avant le 4e prélèvement, quel que soit le mois en cours', () => {
    for (const [paid, period] of [[1, p1], [2, p2]] as const) {
      const stop = computeInstallmentStopAt({ installmentsTotal: 3, paidInvoiceCount: paid, billingCycleAnchor: anchor, ...period })!;
      expect(stop).toBe(forbidden - MARGIN);
      expect(stop).toBeGreaterThan(utc('2026-03-31T10:00:00Z')); // le 3e prélèvement a bien lieu
    }
  });

  it('10 fois sur une année : le 11e prélèvement est toujours empêché (l’ancien calcul « 30 jours » dérivait)', () => {
    const a = utc('2026-09-09T13:26:00Z');
    const period = { currentPeriodStart: a, currentPeriodEnd: addBillingMonths(a, 1) };
    const stop = computeInstallmentStopAt({ installmentsTotal: 10, paidInvoiceCount: 1, billingCycleAnchor: a, ...period })!;
    expect(stop).toBe(addBillingMonths(a, 10) - MARGIN); // 9 juil. 2027 13:26 − 12 h
    expect(stop).toBeGreaterThan(addBillingMonths(a, 9)); // le 10e (9 juin 2027) a bien lieu
  });

  it('mensualité refusée encore impayée : une échéance de rattrapage, pas plus', () => {
    // Période 3, seulement 2 payées (la 3e a été refusée) → il reste 1 mensualité à encaisser.
    const stop = computeInstallmentStopAt({ installmentsTotal: 3, paidInvoiceCount: 2, billingCycleAnchor: anchor, ...p3 })!;
    expect(stop).toBe(addBillingMonths(anchor, 4) - MARGIN);
  });

  it('tout est payé : pas de date (l’abonnement est annulé immédiatement)', () => {
    expect(computeInstallmentStopAt({ installmentsTotal: 3, paidInvoiceCount: 3, billingCycleAnchor: anchor, ...p3 })).toBeNull();
  });

  it('sans ancrage : mois calendaires depuis la fin de la période', () => {
    const stop = computeInstallmentStopAt({ installmentsTotal: 3, paidInvoiceCount: 1, ...p1 })!;
    expect(stop).toBe(addBillingMonths(p1.currentPeriodEnd, 2) - MARGIN);
  });
});

describe('mensualité réglée', () => {
  it('prélevée, ou marquée payée hors Stripe ; pas une facture gratuite', () => {
    expect(isPaidInstallmentInvoice({ status: 'paid', amount_paid: 9100 })).toBe(true);
    expect(isPaidInstallmentInvoice({ status: 'paid', amount_paid: 0, paid_out_of_band: true, total: 9100 })).toBe(true);
    expect(isPaidInstallmentInvoice({ status: 'paid', amount_paid: 0, total: 0 })).toBe(false);
    expect(isPaidInstallmentInvoice({ status: 'paid', amount_paid: 0, paid_out_of_band: true, total: 0 })).toBe(false);
    expect(isPaidInstallmentInvoice({ status: 'open', amount_paid: 0, total: 9100 })).toBe(false);
  });

  it('5 fois dont une réglée par lien de régularisation (marquée payée) → arrêt à 5, pas de 6e prélèvement', async () => {
    const paid = [
      ...Array.from({ length: 4 }, (_, i) => ({ id: `in_${i}`, status: 'paid', amount_paid: 9100 })),
      { id: 'in_oob', status: 'paid', amount_paid: 0, paid_out_of_band: true, total: 9100 },
    ];
    const c = {
      subscriptions: {
        retrieve: jest.fn().mockResolvedValue({ status: 'active', metadata: { installments_total: '5' } }),
        cancel: jest.fn().mockResolvedValue({}),
        update: jest.fn(),
      },
      invoices: {
        list: jest.fn(async (p: any) => ({ data: p.status === 'paid' ? paid : [{ id: 'in_open' }] })),
        voidInvoice: jest.fn().mockResolvedValue({}),
      },
    };
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res).toMatchObject({ action: 'cancelled', paidCount: 5, voidedInvoiceIds: ['in_open'] });
    expect(c.subscriptions.cancel).toHaveBeenCalledWith('sub_1');
  });

  it("date d'arrêt posée sans prorata (aucun crédit ni facture en plus)", async () => {
    const a = utc('2026-01-31T10:00:00Z');
    const c = {
      subscriptions: {
        retrieve: jest.fn().mockResolvedValue({
          status: 'active',
          metadata: { installments_total: '3' },
          billing_cycle_anchor: a,
          current_period_start: a,
          current_period_end: addBillingMonths(a, 1),
          cancel_at: null,
        }),
        cancel: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      invoices: {
        list: jest.fn(async (p: any) => ({ data: p.status === 'paid' ? [{ id: 'in_1', status: 'paid', amount_paid: 100 }] : [] })),
        voidInvoice: jest.fn(),
      },
    };
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res.action).toBe('cancel_at_set');
    expect(c.subscriptions.update).toHaveBeenCalledWith('sub_1', {
      cancel_at: utc('2026-04-30T10:00:00Z') - MARGIN,
      proration_behavior: 'none',
    });
  });
});
