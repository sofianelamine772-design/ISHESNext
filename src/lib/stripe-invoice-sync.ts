import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { insertPaiementWithStripeAccount } from '@/lib/paiements-insert';
import { getBaseEmail } from '@/lib/stripe-checkout-fulfillment';
import {
  getStripeClient,
  isPresentielStripeConfigured,
  type StripeAccountId,
} from '@/lib/stripe-accounts';

const ACTIVE_INSCRIPTION_STATUSES = ['valide', 'en_attente', 'actif', 'en_attente_daffectation'];

export type InvoiceRecordStatus = 'succeeded' | 'failed';

export type RecordInvoiceResult =
  | { action: 'inserted' | 'updated'; paymentId: string; etudiantId: string }
  | { action: 'unchanged'; paymentId: string; etudiantId: string }
  | { action: 'skipped'; reason: string };

function idOf(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return (value as { id?: string }).id || null;
}

/**
 * Retrouve l'élève (payeur) d'une facture Stripe.
 * 1. Email de la facture  2. Email du client Stripe  3. Paiement initial (checkout) de l'abonnement
 */
export async function resolveStudentForInvoice(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  const emails = new Set<string>();
  if (invoice.customer_email) emails.add(getBaseEmail(invoice.customer_email));

  const customerId = idOf(invoice.customer);
  if (customerId) {
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!('deleted' in customer && customer.deleted) && (customer as Stripe.Customer).email) {
        emails.add(getBaseEmail((customer as Stripe.Customer).email!));
      }
    } catch {}
  }

  for (const email of emails) {
    if (!email) continue;
    const { data } = await supabaseAdmin
      .from('etudiants')
      .select('id')
      .ilike('email', email)
      .order('created_at', { ascending: true })
      .limit(1);
    if (data?.[0]?.id) return data[0].id;
  }

  // Fallback : l'abonnement vient d'une session checkout déjà enregistrée en base
  const subscriptionId = idOf((invoice as any).subscription);
  if (subscriptionId) {
    try {
      const sessions = await stripe.checkout.sessions.list({ subscription: subscriptionId, limit: 5 });
      const ids = sessions.data.map((s) => s.id);
      if (ids.length) {
        const { data } = await supabaseAdmin
          .from('paiements')
          .select('etudiant_id')
          .in('stripe_session_id', ids)
          .not('etudiant_id', 'is', null)
          .limit(1);
        if (data?.[0]?.etudiant_id) return data[0].etudiant_id;
      }
    } catch {}
  }

  return null;
}

/**
 * Factures à enregistrer comme mensualités (hors 1er mois déjà loggé via checkout).
 * Ignore les factures one-shot Checkout (`invoice_creation`, billing_reason manual)
 * qui doublonneraient le paiement `cs_…`.
 */
export function shouldRecordSubscriptionInvoice(invoice: {
  billing_reason?: string | null;
  subscription?: string | { id?: string } | null;
}): { ok: true } | { ok: false; reason: string } {
  const subscriptionId =
    typeof invoice.subscription === 'string'
      ? invoice.subscription
      : invoice.subscription?.id || null;
  if (!subscriptionId) {
    return {
      ok: false,
      reason: 'facture hors abonnement (checkout 1× / manuel — déjà via cs_…)',
    };
  }
  if (invoice.billing_reason === 'subscription_create') {
    return { ok: false, reason: 'subscription_create (géré par checkout)' };
  }
  return { ok: true };
}

/**
 * Enregistre (ou met à jour) une facture d'abonnement dans `paiements`.
 * Idempotent : la clé est l'ID de facture `in_…`. Un échec suivi d'un succès
 * (nouvelle tentative) met à jour la même ligne.
 */
export async function recordInvoicePayment(params: {
  stripe: Stripe;
  invoice: Stripe.Invoice;
  status: InvoiceRecordStatus;
  stripeAccount: StripeAccountId;
  /**
   * Élève déjà connu (celui qui porte le paiement initial de l'abonnement).
   * Évite de re-deviner l'élève par e-mail quand une mensualité manque en base.
   */
  preferredEtudiantId?: string | null;
}): Promise<RecordInvoiceResult> {
  const { stripe, invoice, status, stripeAccount } = params;

  const gate = shouldRecordSubscriptionInvoice(invoice);
  if (!gate.ok) {
    return { action: 'skipped', reason: gate.reason };
  }

  const amountInCents = invoice.amount_paid > 0 ? invoice.amount_paid : invoice.amount_due;
  if (!amountInCents) return { action: 'skipped', reason: 'montant nul' };

  const errorMessage =
    status === 'failed'
      ? (invoice as any).last_finalization_error?.message ||
        (invoice as any).last_payment_error?.message ||
        'Prélèvement refusé par la banque'
      : null;

  const { data: existing } = await supabaseAdmin
    .from('paiements')
    .select('id, status, etudiant_id')
    .eq('stripe_session_id', invoice.id)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (existing) {
    if (existing.status === status || existing.status === 'succeeded') {
      return { action: 'unchanged', paymentId: existing.id, etudiantId: existing.etudiant_id };
    }
    const { error } = await supabaseAdmin
      .from('paiements')
      .update({ status, error_message: errorMessage, amount: amountInCents / 100 })
      .eq('id', existing.id);
    if (error) throw error;
    return { action: 'updated', paymentId: existing.id, etudiantId: existing.etudiant_id };
  }

  const etudiantId = params.preferredEtudiantId || (await resolveStudentForInvoice(stripe, invoice));
  if (!etudiantId) {
    return { action: 'skipped', reason: `aucun élève trouvé pour ${invoice.customer_email || idOf(invoice.customer)}` };
  }

  const { data: inscription } = await supabaseAdmin
    .from('inscriptions')
    .select('id')
    .eq('etudiant_id', etudiantId)
    .in('status', ACTIVE_INSCRIPTION_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: inserted, error } = await insertPaiementWithStripeAccount({
    inscription_id: inscription?.id || null,
    etudiant_id: etudiantId,
    stripe_session_id: invoice.id,
    amount: amountInCents / 100,
    currency: (invoice.currency || 'eur').toUpperCase(),
    status,
    error_message: errorMessage,
    stripe_account: stripeAccount,
    created_at: new Date(
      ((invoice as any).status_transitions?.paid_at || invoice.created) * 1000,
    ).toISOString(),
  });
  if (error || !inserted?.id) throw error || new Error('Insert paiement échoué');

  return { action: 'inserted', paymentId: inserted.id, etudiantId };
}

/** Statut à enregistrer pour une facture, ou null si rien à enregistrer. */
export function invoiceRecordStatus(invoice: Stripe.Invoice): InvoiceRecordStatus | null {
  if (invoice.status === 'paid') return 'succeeded';
  if (
    (invoice.status === 'open' || invoice.status === 'uncollectible') &&
    (invoice.attempt_count || 0) > 0
  ) {
    return 'failed';
  }
  return null;
}

export type StripeSyncReport = {
  scanned: number;
  inserted: number;
  updated: number;
  skipped: { invoiceId: string; account: StripeAccountId; reason: string }[];
  errors: { invoiceId: string; account: StripeAccountId; message: string }[];
  touchedStudents: string[];
  /** Lignes « échoué » corrigées après relecture de leur facture (quel que soit leur âge). */
  reconciledFailed: number;
  /** Abonnements arrêtés car toutes leurs échéances étaient déjà payées. */
  cancelledSubscriptions: { subscriptionId: string; account: StripeAccountId; paid: number; total: number }[];
};

/**
 * Facture annulée (void) côté Stripe : la ligne « échoué » éventuelle n'a plus
 * lieu d'être (le prélèvement n'était pas dû). On ne touche jamais un succès.
 */
export async function removeVoidedInvoicePayment(
  invoiceId: string,
): Promise<{ etudiantId: string } | null> {
  const { data: rows } = await supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, status')
    .eq('stripe_session_id', invoiceId);
  const failed = (rows || []).filter((r: any) => r.status !== 'succeeded');
  if (failed.length === 0) return null;
  for (const r of failed) {
    await supabaseAdmin.from('paiements').delete().eq('id', r.id);
  }
  return { etudiantId: failed[0].etudiant_id };
}

/** Comptes Stripe utilisables (Présentiel seulement s'il est configuré). */
export function configuredStripeAccounts(): StripeAccountId[] {
  return isPresentielStripeConfigured() ? ['distanciel', 'presentiel'] : ['distanciel'];
}

/** `true` si Stripe répond « cet objet n'existe pas sur ce compte ». */
export function isStripeMissingError(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null;
  return e?.code === 'resource_missing' || e?.statusCode === 404;
}

/** Facture Stripe, ou `null` si elle n'existe pas sur ce compte. */
export async function retrieveInvoiceOrNull(invoiceId: string, account: StripeAccountId) {
  try {
    return await getStripeClient(account, { legacyApi: true }).invoices.retrieve(invoiceId);
  } catch (err) {
    if (isStripeMissingError(err)) return null;
    throw err;
  }
}

/**
 * Filet de sécurité indépendant de la fenêtre de dates : chaque ligne « échoué »
 * liée à une facture Stripe (`in_…`) est relue directement chez Stripe, quel que
 * soit son âge.
 *  - facture payée entre-temps (relance tardive, carte changée, paiement depuis
 *    Stripe) → la ligne passe en « réglé » ;
 *  - facture annulée (void) → la ligne est retirée (le prélèvement n'est plus dû) ;
 *  - toujours impayée → inchangée.
 * `retrieve` renvoie `null` si la facture est introuvable sur ce compte.
 */
export async function reconcileFailedInvoicePayments(
  retrieve: (
    invoiceId: string,
    account: StripeAccountId,
  ) => Promise<Pick<Stripe.Invoice, 'status' | 'amount_paid'> | null>,
  accounts: StripeAccountId[],
  /** Limite la relecture à ces élèves (une famille). Sans filtre : toute la base. */
  onlyStudentIds?: string[],
): Promise<{ fixed: number; removed: number; touched: string[]; errors: { invoiceId: string; message: string }[] }> {
  const out = { fixed: 0, removed: 0, touched: [] as string[], errors: [] as { invoiceId: string; message: string }[] };
  if (onlyStudentIds && onlyStudentIds.length === 0) return out;
  let query = supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, stripe_session_id, stripe_account, status')
    .eq('status', 'failed')
    .like('stripe_session_id', 'in_%');
  if (onlyStudentIds) query = query.in('etudiant_id', onlyStudentIds);
  const { data: rows, error } = await query;
  if (error) {
    out.errors.push({ invoiceId: 'paiements', message: error.message });
    return out;
  }
  const touched = new Set<string>();
  for (const row of rows || []) {
    const invoiceId = String(row.stripe_session_id);
    const preferred: StripeAccountId = row.stripe_account === 'presentiel' ? 'presentiel' : 'distanciel';
    const order = [preferred, ...accounts.filter((a) => a !== preferred)].filter((a) => accounts.includes(a));
    try {
      let invoice: Pick<Stripe.Invoice, 'status' | 'amount_paid'> | null = null;
      for (const account of order) {
        invoice = await retrieve(invoiceId, account);
        if (invoice) break;
      }
      if (!invoice) continue;
      if (invoice.status === 'paid') {
        const update: Record<string, unknown> = { status: 'succeeded', error_message: null };
        if (invoice.amount_paid > 0) update.amount = invoice.amount_paid / 100;
        const { error: upErr } = await supabaseAdmin.from('paiements').update(update).eq('id', row.id);
        if (upErr) throw upErr;
        out.fixed++;
        if (row.etudiant_id) touched.add(row.etudiant_id);
      } else if (invoice.status === 'void') {
        const { error: delErr } = await supabaseAdmin.from('paiements').delete().eq('id', row.id);
        if (delErr) throw delErr;
        out.removed++;
        if (row.etudiant_id) touched.add(row.etudiant_id);
      }
    } catch (err: any) {
      out.errors.push({ invoiceId, message: err?.message || String(err) });
    }
  }
  out.touched = [...touched];
  return out;
}

/** Relit les factures Stripe récentes (tous comptes) et comble les paiements manquants en base. */
export async function syncStripeInvoices(days = 60): Promise<StripeSyncReport> {
  const report: StripeSyncReport = {
    scanned: 0, inserted: 0, updated: 0, reconciledFailed: 0, skipped: [], errors: [], touchedStudents: [], cancelledSubscriptions: [],
  };
  const touched = new Set<string>();
  const accounts: StripeAccountId[] = isPresentielStripeConfigured()
    ? ['distanciel', 'presentiel']
    : ['distanciel'];
  const since = Math.floor(Date.now() / 1000) - days * 86400;

  const { enforceInstallmentStop } = await import('@/lib/stripe-subscription-stop');

  for (const account of accounts) {
    const stripe = getStripeClient(account, { legacyApi: true });
    // Un seul contrôle « N mensualités » par abonnement et par passage.
    const stopChecked = new Map<string, Awaited<ReturnType<typeof enforceInstallmentStop>> | null>();
    const checkStop = async (subscriptionId: string) => {
      if (!stopChecked.has(subscriptionId)) {
        try {
          stopChecked.set(subscriptionId, await enforceInstallmentStop(stripe as any, subscriptionId));
        } catch (err: any) {
          stopChecked.set(subscriptionId, null);
          report.errors.push({ invoiceId: subscriptionId, account, message: `arrêt abonnement : ${err?.message || err}` });
        }
      }
      return stopChecked.get(subscriptionId);
    };

    for await (const invoice of stripe.invoices.list({ created: { gte: since }, limit: 100 })) {
      report.scanned++;
      const rawSub = (invoice as any).subscription;
      const subscriptionId = typeof rawSub === 'string' ? rawSub : rawSub?.id || null;
      if (subscriptionId) {
        const stop = await checkStop(subscriptionId);
        if (stop?.action === 'cancelled' && stop.voidedInvoiceIds.includes(invoice.id!)) {
          // Prélèvement au-delà des N mensualités : annulé, pas une dette.
          const removed = await removeVoidedInvoicePayment(invoice.id!);
          if (removed) touched.add(removed.etudiantId);
          report.skipped.push({ invoiceId: invoice.id!, account, reason: 'facture annulée : abonnement déjà soldé' });
          continue;
        }
      }
      if (invoice.status === 'void' && invoice.id) {
        const removed = await removeVoidedInvoicePayment(invoice.id);
        if (removed) touched.add(removed.etudiantId);
        continue;
      }
      const status = invoiceRecordStatus(invoice);
      if (!status || !shouldRecordSubscriptionInvoice(invoice).ok) continue;
      try {
        const res = await recordInvoicePayment({ stripe, invoice, status, stripeAccount: account });
        if (res.action === 'inserted') report.inserted++;
        if (res.action === 'updated') report.updated++;
        if (res.action === 'skipped') {
          report.skipped.push({ invoiceId: invoice.id!, account, reason: res.reason });
        } else if (res.action !== 'unchanged') {
          touched.add(res.etudiantId);
        }
      } catch (err: any) {
        report.errors.push({ invoiceId: invoice.id!, account, message: err?.message || String(err) });
      }
    }
  }

  // Filet indépendant des factures : tous les abonnements encore vivants
  // (même sans facture récente) sont contrôlés contre leur nombre d'échéances.
  for (const account of accounts) {
    const stripe = getStripeClient(account, { legacyApi: true });
    for (const status of ['active', 'past_due', 'unpaid', 'trialing'] as const) {
      try {
        for await (const sub of stripe.subscriptions.list({ status, limit: 100 })) {
          if (!sub.metadata?.installments_total) continue;
          try {
            const stop = await enforceInstallmentStop(stripe as any, sub.id);
            if (stop.action === 'cancelled') {
              report.cancelledSubscriptions.push({ subscriptionId: sub.id, account, paid: stop.paidCount, total: stop.total || 0 });
              for (const invoiceId of stop.voidedInvoiceIds) {
                const removed = await removeVoidedInvoicePayment(invoiceId);
                if (removed) touched.add(removed.etudiantId);
              }
            }
          } catch (err: any) {
            report.errors.push({ invoiceId: sub.id, account, message: `arrêt abonnement : ${err?.message || err}` });
          }
        }
      } catch (err: any) {
        report.errors.push({ invoiceId: `subscriptions:${status}`, account, message: err?.message || String(err) });
      }
    }
  }

  // Anciennes lignes « échoué » : relues une à une, même hors de la fenêtre de dates.
  try {
    const rec = await reconcileFailedInvoicePayments(retrieveInvoiceOrNull, accounts);
    report.reconciledFailed = rec.fixed + rec.removed;
    rec.touched.forEach((id) => touched.add(id));
    for (const e of rec.errors) {
      report.errors.push({ invoiceId: e.invoiceId, account: 'distanciel', message: `relecture échec : ${e.message}` });
    }
  } catch (err: any) {
    report.errors.push({ invoiceId: 'reconcile-failed', account: 'distanciel', message: err?.message || String(err) });
  }

  report.touchedStudents = [...touched];
  return report;
}
