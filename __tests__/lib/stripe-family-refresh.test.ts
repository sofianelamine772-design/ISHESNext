/// <reference types="jest" />
/**
 * Ouverture d'un dossier : les paiements Stripe de la famille sont relus et la
 * base corrigée (relance réussie, mensualité absente), sans doublon.
 */
const rows: Record<string, any>[] = [];
const inscriptions: Record<string, any>[] = [];
let nextId = 100;
function builder(table: string) {
  const source = table === 'paiements' ? rows : table === 'inscriptions' ? inscriptions : [];
  const filters: Array<(r: any) => boolean> = [];
  let op: 'select' | 'update' | 'delete' = 'select';
  let payload: any = {};
  const exec = () => {
    const matched = source.filter((r) => filters.every((f) => f(r)));
    if (op === 'update') matched.forEach((r) => Object.assign(r, payload));
    if (op === 'delete') matched.forEach((r) => source.splice(source.indexOf(r), 1));
    return matched;
  };
  const api: any = {
    select: () => api,
    order: () => api,
    limit: () => api,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), api),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), api),
    like: (c: string, v: string) => (filters.push((r) => String(r[c]).startsWith(v.replace('%', ''))), api),
    update: (p: any) => ((op = 'update'), (payload = p), api),
    delete: () => ((op = 'delete'), api),
    maybeSingle: async () => ({ data: exec()[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown) => resolve({ data: exec(), error: null }),
  };
  return api;
}
jest.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: (t: string) => builder(t) } }));
jest.mock('@/lib/paiements-insert', () => ({
  insertPaiementWithStripeAccount: jest.fn(async (p: any) => {
    const row = { id: `p${nextId++}`, ...p };
    rows.push(row);
    return { data: row, error: null };
  }),
}));
jest.mock('@/lib/stripe-checkout-fulfillment', () => ({ getBaseEmail: (e: string) => e.toLowerCase() }));

import {
  FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS,
  FAMILY_REFRESH_MIN_INTERVAL_MS,
  __resetFamilyRefreshThrottleForTests,
  releaseFamilyRefresh,
  refreshFamilyStripePayments,
  shouldRefreshFamilyNow,
  type FamilyRefreshStripe,
} from '@/lib/stripe-family-refresh';

const inv = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    status: 'paid',
    amount_paid: 28800,
    amount_due: 28800,
    attempt_count: 1,
    currency: 'eur',
    created: 1790000000,
    billing_reason: 'subscription_cycle',
    subscription: 'sub_fam',
    customer: 'cus_1',
    customer_email: 'parent@example.com',
    status_transitions: { paid_at: 1790000500 },
    ...over,
  }) as any;

function fakeStripe(invoices: any[], calls: string[] = []): FamilyRefreshStripe {
  const byId = new Map(invoices.map((i) => [i.id, i]));
  return {
    accounts: ['distanciel', 'presentiel'],
    retrieveInvoice: async (id) => (calls.push(`retrieve:${id}`), byId.get(id) ?? null) as any,
    subscriptionOfSession: async (sessionId, account) => {
      calls.push(`session:${sessionId}@${account}`);
      if (sessionId === 'cs_live_une_fois') return null;
      return account === 'distanciel' ? 'sub_fam' : undefined;
    },
    listSubscriptionInvoices: async (sub) => (calls.push(`list:${sub}`), invoices),
    client: () => ({ customers: { retrieve: async () => ({ email: 'parent@example.com' }) } }) as any,
  };
}

beforeEach(() => {
  rows.length = 0;
  inscriptions.length = 0;
  nextId = 100;
  __resetFamilyRefreshThrottleForTests();
  // Famille type : 5 × 288 €, 1re mensualité au checkout, septembre refusé.
  rows.push(
    { id: 'p1', etudiant_id: 'chayma', stripe_session_id: 'cs_live_famille', stripe_account: 'distanciel', status: 'succeeded', amount: 288 },
    { id: 'p2', etudiant_id: 'chayma', stripe_session_id: 'in_sept', stripe_account: 'distanciel', status: 'failed', amount: 288, error_message: 'Prélèvement refusé par la banque' },
    { id: 'p3', etudiant_id: 'chayma', stripe_session_id: 'in_oct', stripe_account: 'distanciel', status: 'succeeded', amount: 288 },
    { id: 'p9', etudiant_id: 'autre', stripe_session_id: 'in_autre_famille', stripe_account: 'distanciel', status: 'failed', amount: 50 },
  );
});

describe('rafraîchissement Stripe d’une famille', () => {
  it('prélèvement refusé puis payé à la 2e tentative → « réglé », sans doublon', async () => {
    const stripe = fakeStripe([
      inv('in_create', { billing_reason: 'subscription_create' }),
      inv('in_sept'),
      inv('in_oct'),
    ]);
    const res = await refreshFamilyStripePayments(['chayma', 'ayoub', 'ismael'], stripe);

    expect(res.changed).toBe(true);
    expect(res.fixed).toBe(1);
    expect(res.inserted).toBe(0);
    expect(res.touched).toEqual(['chayma']);
    expect(rows.find((r) => r.id === 'p2')).toMatchObject({ status: 'succeeded', error_message: null, amount: 288 });
    expect(rows.filter((r) => r.etudiant_id === 'chayma')).toHaveLength(3);
    // l'autre famille n'est jamais touchée
    expect(rows.find((r) => r.id === 'p9')).toMatchObject({ status: 'failed' });
  });

  it('mensualité payée chez Stripe mais absente de la base → ajoutée une seule fois', async () => {
    rows.find((r) => r.id === 'p2')!.status = 'succeeded';
    const stripe = fakeStripe([inv('in_sept'), inv('in_oct'), inv('in_nov')]);

    const first = await refreshFamilyStripePayments(['chayma'], stripe);
    const second = await refreshFamilyStripePayments(['chayma'], stripe);

    expect(first.inserted).toBe(1);
    expect(second.changed).toBe(false);
    expect(rows.filter((r) => r.stripe_session_id === 'in_nov')).toHaveLength(1);
    expect(rows.find((r) => r.stripe_session_id === 'in_nov')).toMatchObject({ status: 'succeeded', amount: 288, etudiant_id: 'chayma' });
  });

  it('tout est déjà à jour → aucun changement', async () => {
    rows.find((r) => r.id === 'p2')!.status = 'succeeded';
    const res = await refreshFamilyStripePayments(['chayma'], fakeStripe([inv('in_sept'), inv('in_oct')]));
    expect(res).toMatchObject({ changed: false, fixed: 0, inserted: 0, updated: 0 });
  });

  it('prélèvement toujours impayé → reste « échoué » ; facture annulée → ligne retirée', async () => {
    const stillOpen = await refreshFamilyStripePayments(
      ['chayma'],
      fakeStripe([inv('in_sept', { status: 'open', amount_paid: 0 }), inv('in_oct')]),
    );
    expect(stillOpen.changed).toBe(false);
    expect(rows.find((r) => r.id === 'p2')).toMatchObject({ status: 'failed' });

    const voided = await refreshFamilyStripePayments(
      ['chayma'],
      fakeStripe([inv('in_sept', { status: 'void', amount_paid: 0 }), inv('in_oct')]),
    );
    expect(voided.changed).toBe(true);
    expect(rows.find((r) => r.id === 'p2')).toBeUndefined();
  });

  it('un paiement déjà « réglé » n’est jamais dégradé', async () => {
    rows.find((r) => r.id === 'p2')!.status = 'succeeded';
    const res = await refreshFamilyStripePayments(
      ['chayma'],
      fakeStripe([inv('in_sept'), inv('in_oct', { status: 'open', amount_paid: 0 })]),
    );
    expect(res.changed).toBe(false);
    expect(rows.find((r) => r.id === 'p3')).toMatchObject({ status: 'succeeded' });
  });

  it('paiement en une fois : aucune facture d’abonnement relue', async () => {
    rows.length = 0;
    rows.push({ id: 'p1', etudiant_id: 'solo', stripe_session_id: 'cs_live_une_fois', stripe_account: 'distanciel', status: 'succeeded', amount: 349 });
    const calls: string[] = [];
    const res = await refreshFamilyStripePayments(['solo'], fakeStripe([], calls));
    expect(res.changed).toBe(false);
    expect(calls).toEqual(['session:cs_live_une_fois@distanciel']);
  });

  it('une panne Stripe ne casse rien : erreur rapportée, base intacte', async () => {
    const stripe = fakeStripe([inv('in_sept')]);
    stripe.retrieveInvoice = async () => {
      throw new Error('Stripe indisponible');
    };
    stripe.listSubscriptionInvoices = async () => {
      throw new Error('Stripe indisponible');
    };
    const res = await refreshFamilyStripePayments(['chayma'], stripe);
    expect(res.changed).toBe(false);
    expect(res.errors.length).toBeGreaterThan(0);
    expect(rows.find((r) => r.id === 'p2')).toMatchObject({ status: 'failed' });
  });

  it('anti-rafale : une famille n’est relue qu’une fois par intervalle', () => {
    expect(shouldRefreshFamilyNow('fam', 1_000_000)).toBe(true);
    expect(shouldRefreshFamilyNow('fam', 1_000_000 + 30_000)).toBe(false);
    expect(shouldRefreshFamilyNow('autre', 1_000_000 + 30_000)).toBe(true);
    expect(shouldRefreshFamilyNow('fam', 1_000_000 + FAMILY_REFRESH_MIN_INTERVAL_MS + 1)).toBe(true);
  });
  it('clic « Actualiser » : intervalle court ; vérification ratée → créneau rendu', () => {
    expect(shouldRefreshFamilyNow('clic', 2_000_000, FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS)).toBe(true);
    expect(shouldRefreshFamilyNow('clic', 2_000_000 + 3_000, FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS)).toBe(false);
    expect(shouldRefreshFamilyNow('clic', 2_000_000 + FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS + 1, FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS)).toBe(true);
    // Stripe injoignable : le créneau est rendu, le clic suivant revérifie vraiment.
    releaseFamilyRefresh('clic');
    expect(shouldRefreshFamilyNow('clic', 2_000_000 + FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS + 2, FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS)).toBe(true);
  });
});
