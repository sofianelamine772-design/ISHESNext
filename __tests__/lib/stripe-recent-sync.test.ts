/// <reference types="jest" />
/**
 * Synchronisation légère (ouverture d'un écran admin) et garde-fous associés :
 *  - une mensualité payée absente de la base est ajoutée ;
 *  - un prélèvement refusé puis encaissé (2e essai) passe en « réglé » ;
 *  - jamais de doublon, même si deux traitements insèrent en même temps ;
 *  - les factures au format récent de l'API Stripe sont reconnues.
 */
const rows: Record<string, any>[] = [];
/** Élèves connus en base (recherche par e-mail). */
const students: Record<string, any>[] = [];
let nextId = 100;
function builder(table: string) {
  const filters: Array<(r: any) => boolean> = [];
  let op: 'select' | 'update' | 'delete' = 'select';
  let payload: any = {};
  let single = false;
  const exec = () => {
    if (table === 'etudiants') return students.filter((r) => filters.every((f) => f(r)));
    if (table !== 'paiements') return [];
    const matched = rows.filter((r) => filters.every((f) => f(r)));
    if (op === 'update') matched.forEach((r) => Object.assign(r, payload));
    if (op === 'delete') matched.forEach((r) => rows.splice(rows.indexOf(r), 1));
    return [...matched].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  };
  const api: any = {
    select: () => api,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), api),
    ilike: (c: string, v: string) => (filters.push((r) => String(r[c]).toLowerCase() === v.toLowerCase()), api),
    not: () => api,
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), api),
    like: (c: string, v: string) => (filters.push((r) => String(r[c]).startsWith(v.replace('%', ''))), api),
    gte: (c: string, v: string) => (filters.push((r) => String(r[c] ?? '') >= v), api),
    order: () => api,
    limit: () => api,
    maybeSingle: () => ((single = true), api),
    update: (p: any) => ((op = 'update'), (payload = p), api),
    delete: () => ((op = 'delete'), api),
    then: (resolve: (v: unknown) => unknown) => {
      const data = exec();
      return resolve({ data: single ? data[0] ?? null : data, error: null });
    },
  };
  return api;
}
jest.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: (t: string) => builder(t) } }));

/** Appelé juste avant l'insertion : permet de simuler un traitement concurrent. */
let beforeInsert: (() => void) | null = null;
jest.mock('@/lib/paiements-insert', () => ({
  insertPaiementWithStripeAccount: jest.fn(async (p: any) => {
    beforeInsert?.();
    const row = { id: `p${nextId++}`, ...p };
    rows.push(row);
    return { data: { id: row.id }, error: null };
  }),
}));

const stripeInvoices: Record<string, any[]> = { distanciel: [], presentiel: [] };
const retrieved: Record<string, any> = {};
const listCalls: any[] = [];
jest.mock('@/lib/stripe-accounts', () => ({
  isPresentielStripeConfigured: () => true,
  getStripeClient: (account: 'distanciel' | 'presentiel') => ({
    invoices: {
      list: (params: any) => {
        listCalls.push({ account, ...params });
        const items = stripeInvoices[account];
        return { async *[Symbol.asyncIterator]() { for (const i of items) yield i; } };
      },
      retrieve: async (id: string) => {
        if (!retrieved[id]) throw Object.assign(new Error('missing'), { code: 'resource_missing' });
        return retrieved[id];
      },
    },
    customers: { retrieve: async () => ({ email: null }) },
    checkout: { sessions: { list: async () => ({ data: [] }) } },
  }),
}));
jest.mock('@/lib/stripe-checkout-fulfillment', () => ({ getBaseEmail: (e: string) => e.toLowerCase() }));

import {
  invoiceSubscriptionId,
  recordInvoicePayment,
  shouldRecordSubscriptionInvoice,
  syncRecentPaidInvoices,
} from '@/lib/stripe-invoice-sync';

const paidInvoice = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  status: 'paid',
  amount_paid: 9100,
  amount_due: 9100,
  currency: 'eur',
  created: 1_800_000_000,
  billing_reason: 'subscription_cycle',
  subscription: 'sub_1',
  ...extra,
});

beforeEach(() => {
  rows.length = 0;
  students.length = 0;
  nextId = 100;
  beforeInsert = null;
  listCalls.length = 0;
  stripeInvoices.distanciel = [];
  stripeInvoices.presentiel = [];
  for (const k of Object.keys(retrieved)) delete retrieved[k];
});

describe("identifiant d'abonnement d'une facture", () => {
  it('ancien et nouveau format de l’API Stripe', () => {
    expect(invoiceSubscriptionId({ subscription: 'sub_a' })).toBe('sub_a');
    expect(invoiceSubscriptionId({ subscription: { id: 'sub_b' } })).toBe('sub_b');
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_c' } } })).toBe('sub_c');
    expect(invoiceSubscriptionId({ parent: null })).toBeNull();
  });

  it('une mensualité au nouveau format est bien à enregistrer', () => {
    expect(
      shouldRecordSubscriptionInvoice({
        billing_reason: 'subscription_cycle',
        parent: { subscription_details: { subscription: 'sub_c' } },
      }).ok,
    ).toBe(true);
    expect(shouldRecordSubscriptionInvoice({ billing_reason: 'manual' }).ok).toBe(false);
  });
});

describe('enregistrement d’une facture : jamais de doublon', () => {
  it('deux insertions simultanées de la même facture → une seule ligne conservée', async () => {
    // Un autre traitement insère la même facture juste avant le nôtre.
    beforeInsert = () => {
      rows.push({ id: 'p001', etudiant_id: 'e1', stripe_session_id: 'in_x', status: 'succeeded', amount: 91 });
      beforeInsert = null;
    };
    const res = await recordInvoicePayment({
      stripe: {} as any,
      invoice: paidInvoice('in_x') as any,
      status: 'succeeded',
      stripeAccount: 'distanciel',
      preferredEtudiantId: 'e1',
    });
    expect(res).toMatchObject({ action: 'unchanged', paymentId: 'p001' });
    expect(rows.filter((r) => r.stripe_session_id === 'in_x')).toHaveLength(1);
  });

  it("ligne concurrente d'identifiant plus GRAND, insérée en même temps → une seule ligne au final", async () => {
    beforeInsert = () => {
      rows.push({ id: 'p999', etudiant_id: 'e1', stripe_session_id: 'in_z', status: 'succeeded', amount: 91 });
      beforeInsert = null;
    };
    const res = await recordInvoicePayment({
      stripe: {} as any,
      invoice: paidInvoice('in_z') as any,
      status: 'succeeded',
      stripeAccount: 'distanciel',
      preferredEtudiantId: 'e1',
    });
    expect(res.action).toBe('inserted');
    expect(rows.filter((r) => r.stripe_session_id === 'in_z')).toHaveLength(1);
  });

  it('doublon « échoué » + « réglé » → la ligne « réglé » est gardée', async () => {
    beforeInsert = () => {
      rows.push({ id: 'p001', etudiant_id: 'e1', stripe_session_id: 'in_w', status: 'failed', amount: 91 });
      beforeInsert = null;
    };
    await recordInvoicePayment({
      stripe: {} as any,
      invoice: paidInvoice('in_w') as any,
      status: 'succeeded',
      stripeAccount: 'distanciel',
      preferredEtudiantId: 'e1',
    });
    const left = rows.filter((r) => r.stripe_session_id === 'in_w');
    expect(left).toHaveLength(1);
    expect(left[0].status).toBe('succeeded');
  });

  it('insertion seule → ligne créée normalement', async () => {
    const res = await recordInvoicePayment({
      stripe: {} as any,
      invoice: paidInvoice('in_y') as any,
      status: 'succeeded',
      stripeAccount: 'distanciel',
      preferredEtudiantId: 'e1',
    });
    expect(res.action).toBe('inserted');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stripe_session_id: 'in_y', status: 'succeeded', amount: 91, etudiant_id: 'e1' });
  });
});

describe('synchronisation légère', () => {
  it('2e essai réussi : la ligne « échoué » passe en « réglé », sans doublon', async () => {
    rows.push({ id: 'p1', etudiant_id: 'e1', stripe_session_id: 'in_retry', stripe_account: 'distanciel', status: 'failed', amount: 91, error_message: 'Refusé', created_at: new Date().toISOString() });
    stripeInvoices.distanciel = [paidInvoice('in_retry')];
    retrieved.in_retry = paidInvoice('in_retry');

    const report = await syncRecentPaidInvoices(7);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'succeeded', error_message: null, amount: 91 });
    expect(report.updated + report.reconciledFailed).toBeGreaterThan(0);
    expect(report.touchedStudents).toEqual(['e1']);
  });

  it('échec récent (facture hors liste des 7 jours) payé depuis → « réglé »', async () => {
    rows.push({ id: 'p1', etudiant_id: 'e7', stripe_session_id: 'in_old', stripe_account: 'presentiel', status: 'failed', amount: 48, created_at: new Date(Date.now() - 40 * 864e5).toISOString() });
    retrieved.in_old = { id: 'in_old', status: 'paid', amount_paid: 4800 };

    const report = await syncRecentPaidInvoices(7);
    expect(rows[0].status).toBe('succeeded');
    expect(report.reconciledFailed).toBe(1);
    expect(report.touchedStudents).toEqual(['e7']);
  });

  it('mensualité payée absente de la base → ajoutée au bon élève, une seule fois', async () => {
    students.push({ id: 'e5', email: 'parent@exemple.fr' });
    stripeInvoices.distanciel = [paidInvoice('in_new', { customer_email: 'Parent@exemple.fr' })];

    const first = await syncRecentPaidInvoices(7);
    expect(first.inserted).toBe(1);
    expect(first.touchedStudents).toEqual(['e5']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stripe_session_id: 'in_new', etudiant_id: 'e5', status: 'succeeded', amount: 91, stripe_account: 'distanciel' });

    const second = await syncRecentPaidInvoices(7);
    expect(second.inserted).toBe(0);
    expect(rows).toHaveLength(1);
  });

  it('déjà à jour : aucune écriture, aucun élève à recalculer', async () => {
    rows.push({ id: 'p1', etudiant_id: 'e1', stripe_session_id: 'in_ok', stripe_account: 'distanciel', status: 'succeeded', amount: 91 });
    stripeInvoices.distanciel = [paidInvoice('in_ok')];

    const report = await syncRecentPaidInvoices(7);
    expect(report).toMatchObject({ inserted: 0, updated: 0, reconciledFailed: 0, touchedStudents: [], errors: [] });
    expect(rows).toHaveLength(1);
  });

  it('ne lit que les factures payées et ignore le 1er mois (déjà enregistré par le checkout)', async () => {
    stripeInvoices.distanciel = [paidInvoice('in_first', { billing_reason: 'subscription_create' })];
    const report = await syncRecentPaidInvoices(7);
    expect(rows).toHaveLength(0);
    expect(report.inserted).toBe(0);
    expect(listCalls.every((c) => c.status === 'paid' && c.created?.gte > 0)).toBe(true);
    expect(listCalls.map((c) => c.account)).toEqual(['distanciel', 'presentiel']);
  });

  it('échec de plus de 90 jours : laissé à la tâche de nuit (pas relu à chaque ouverture)', async () => {
    rows.push({ id: 'p1', etudiant_id: 'e8', stripe_session_id: 'in_vieux', stripe_account: 'distanciel', status: 'failed', amount: 48, created_at: new Date(Date.now() - 120 * 864e5).toISOString() });
    retrieved.in_vieux = { id: 'in_vieux', status: 'paid', amount_paid: 4800 };
    const report = await syncRecentPaidInvoices(7);
    expect(rows[0].status).toBe('failed');
    expect(report.reconciledFailed).toBe(0);
  });

  it('un échec toujours impayé chez Stripe reste « échoué »', async () => {
    rows.push({ id: 'p1', etudiant_id: 'e1', stripe_session_id: 'in_open', stripe_account: 'distanciel', status: 'failed', amount: 91, created_at: new Date().toISOString() });
    retrieved.in_open = { id: 'in_open', status: 'open', amount_paid: 0 };
    const report = await syncRecentPaidInvoices(7);
    expect(rows[0].status).toBe('failed');
    expect(report.reconciledFailed).toBe(0);
  });
});
