/// <reference types="jest" />
/**
 * Une ligne « échoué » ancienne (hors fenêtre de synchro) dont la facture a été
 * payée plus tard chez Stripe doit repasser en « réglé » toute seule.
 */
const rows: Record<string, any>[] = [];
function builder() {
  const filters: Array<(r: any) => boolean> = [];
  let op: 'select' | 'update' | 'delete' = 'select';
  let payload: any = {};
  const exec = () => {
    const matched = rows.filter((r) => filters.every((f) => f(r)));
    if (op === 'update') matched.forEach((r) => Object.assign(r, payload));
    if (op === 'delete') matched.forEach((r) => rows.splice(rows.indexOf(r), 1));
    return matched;
  };
  const api: any = {
    select: () => api,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), api),
    like: (c: string, v: string) => (filters.push((r) => String(r[c]).startsWith(v.replace('%', ''))), api),
    update: (p: any) => ((op = 'update'), (payload = p), api),
    delete: () => ((op = 'delete'), api),
    then: (resolve: (v: unknown) => unknown) => resolve({ data: exec(), error: null }),
  };
  return api;
}
jest.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: () => builder() } }));
jest.mock('@/lib/paiements-insert', () => ({ insertPaiementWithStripeAccount: jest.fn() }));

import { reconcileFailedInvoicePayments } from '@/lib/stripe-invoice-sync';

describe('relecture des anciens prélèvements échoués', () => {
  beforeEach(() => {
    rows.length = 0;
    rows.push(
      { id: 'p1', etudiant_id: 'e1', stripe_session_id: 'in_paye_plus_tard', stripe_account: 'distanciel', status: 'failed', amount: 288, error_message: 'Refusé' },
      { id: 'p2', etudiant_id: 'e2', stripe_session_id: 'in_toujours_impaye', stripe_account: 'distanciel', status: 'failed', amount: 96, error_message: 'Refusé' },
      { id: 'p3', etudiant_id: 'e3', stripe_session_id: 'in_annulee', stripe_account: 'presentiel', status: 'failed', amount: 96, error_message: 'Refusé' },
      { id: 'p4', etudiant_id: 'e4', stripe_session_id: 'manual_123', stripe_account: null, status: 'failed', amount: 50 },
      { id: 'p5', etudiant_id: 'e5', stripe_session_id: 'in_ok', stripe_account: 'distanciel', status: 'succeeded', amount: 96 },
    );
  });

  const stripeState: Record<string, any> = {
    in_paye_plus_tard: { status: 'paid', amount_paid: 28800 },
    in_toujours_impaye: { status: 'open', amount_paid: 0 },
    in_annulee: { status: 'void', amount_paid: 0 },
  };

  it('payée → réglé, annulée → retirée, impayée → inchangée, le reste intact', async () => {
    const seen: string[] = [];
    const res = await reconcileFailedInvoicePayments(async (id, account) => {
      seen.push(`${id}@${account}`);
      return stripeState[id] ?? null;
    }, ['distanciel', 'presentiel']);

    expect(res.fixed).toBe(1);
    expect(res.removed).toBe(1);
    expect(res.touched.sort()).toEqual(['e1', 'e3']);
    expect(rows.find((r) => r.id === 'p1')).toMatchObject({ status: 'succeeded', error_message: null, amount: 288 });
    expect(rows.find((r) => r.id === 'p2')).toMatchObject({ status: 'failed' });
    expect(rows.find((r) => r.id === 'p3')).toBeUndefined();
    expect(rows.find((r) => r.id === 'p4')).toMatchObject({ status: 'failed' });
    expect(rows.find((r) => r.id === 'p5')).toMatchObject({ status: 'succeeded' });
    // seules les factures Stripe en échec sont relues, sur leur compte d'abord
    expect(seen).toEqual(['in_paye_plus_tard@distanciel', 'in_toujours_impaye@distanciel', 'in_annulee@presentiel']);
  });

  it('facture introuvable sur le premier compte : on essaie l’autre', async () => {
    rows.length = 0;
    rows.push({ id: 'p9', etudiant_id: 'e9', stripe_session_id: 'in_autre_compte', stripe_account: 'distanciel', status: 'failed', amount: 10 });
    const res = await reconcileFailedInvoicePayments(
      async (_id, account) => (account === 'presentiel' ? ({ status: 'paid', amount_paid: 1000 } as any) : null),
      ['distanciel', 'presentiel'],
    );
    expect(res.fixed).toBe(1);
    expect(rows[0].status).toBe('succeeded');
  });

  it('une erreur Stripe sur une facture ne bloque pas les autres', async () => {
    const res = await reconcileFailedInvoicePayments(async (id) => {
      if (id === 'in_toujours_impaye') throw new Error('réseau');
      return stripeState[id] ?? null;
    }, ['distanciel', 'presentiel']);
    expect(res.fixed).toBe(1);
    expect(res.errors).toEqual([{ invoiceId: 'in_toujours_impaye', message: 'réseau' }]);
  });
});
