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
 * Abonnement d'une facture, quelle que soit la version de l'API Stripe :
 * anciennes versions → `invoice.subscription` ; versions récentes (2025+) →
 * `invoice.parent.subscription_details.subscription`.
 */
export function invoiceSubscriptionId(invoice: unknown): string | null {
  const inv = invoice as {
    subscription?: unknown;
    parent?: { subscription_details?: { subscription?: unknown } | null } | null;
  } | null;
  return idOf(inv?.subscription) || idOf(inv?.parent?.subscription_details?.subscription) || null;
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
  const subscriptionId = invoiceSubscriptionId(invoice);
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
  parent?: unknown;
}): { ok: true } | { ok: false; reason: string } {
  const subscriptionId = invoiceSubscriptionId(invoice);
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

  // Deux traitements simultanés de la même facture (webhook + synchronisation,
  // ou deux événements Stripe au même instant) peuvent chacun insérer une ligne.
  // Chaque traitement relit TOUTES les lignes de la facture et n'en garde qu'une,
  // choisie de façon identique par tous (« réglé » d'abord, puis plus petit id) :
  // le dernier à relire voit tout et supprime le surplus, quel que soit l'ordre.
  const { data: twins } = await supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, status')
    .eq('stripe_session_id', invoice.id)
    .order('id', { ascending: true });
  if (twins && twins.length > 1) {
    const keep = twins.find((t: { status?: string }) => t.status === 'succeeded') || twins[0];
    for (const t of twins) {
      if (t.id !== keep.id) await supabaseAdmin.from('paiements').delete().eq('id', t.id);
    }
    if (keep.id !== inserted.id) {
      return { action: 'unchanged', paymentId: keep.id, etudiantId: keep.etudiant_id || etudiantId };
    }
  }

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

export type SettleElsewhereOutcome = 'marked_paid' | 'already_paid' | 'void' | 'missing';

/**
 * Une mensualité refusée vient d'être réglée AILLEURS (ancien lien de
 * régularisation = paiement Checkout séparé). Pour que Stripe ne la prélève pas
 * une seconde fois, la facture d'origine est marquée « payée hors Stripe » :
 * Stripe arrête ses nouvelles tentatives et la compte comme mensualité réglée.
 *  - `already_paid` : Stripe l'avait déjà encaissée → le parent a payé deux fois ;
 *  - `void` : facture annulée, plus rien n'était dû ;
 *  - `missing` : facture introuvable sur les comptes configurés.
 */
export async function settleInvoicePaidElsewhere(
  invoiceId: string,
  preferredAccount: StripeAccountId,
): Promise<{ outcome: SettleElsewhereOutcome; account: StripeAccountId | null }> {
  const accounts = configuredStripeAccounts();
  const order = [preferredAccount, ...accounts.filter((a) => a !== preferredAccount)].filter((a) => accounts.includes(a));
  for (const account of order) {
    const invoice = await retrieveInvoiceOrNull(invoiceId, account);
    if (!invoice) continue;
    if (invoice.status === 'paid') return { outcome: 'already_paid', account };
    if (invoice.status === 'void') return { outcome: 'void', account };
    await getStripeClient(account, { legacyApi: true }).invoices.pay(invoiceId, { paid_out_of_band: true });
    return { outcome: 'marked_paid', account };
  }
  return { outcome: 'missing', account: null };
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
  opts: {
    /** Seulement les lignes « échoué » créées depuis cette date (ISO). */
    sinceIso?: string;
    /** Factures relues en parallèle (1 = une par une). */
    concurrency?: number;
  } = {},
): Promise<{ fixed: number; removed: number; touched: string[]; errors: { invoiceId: string; message: string }[] }> {
  const out = { fixed: 0, removed: 0, touched: [] as string[], errors: [] as { invoiceId: string; message: string }[] };
  if (onlyStudentIds && onlyStudentIds.length === 0) return out;
  let query = supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, stripe_session_id, stripe_account, status')
    .eq('status', 'failed')
    .like('stripe_session_id', 'in_%');
  if (onlyStudentIds) query = query.in('etudiant_id', onlyStudentIds);
  if (opts.sinceIso) query = query.gte('created_at', opts.sinceIso);
  const { data: rows, error } = await query;
  if (error) {
    out.errors.push({ invoiceId: 'paiements', message: error.message });
    return out;
  }
  const touched = new Set<string>();
  const handleRow = async (row: any) => {
    const invoiceId = String(row.stripe_session_id);
    const preferred: StripeAccountId = row.stripe_account === 'presentiel' ? 'presentiel' : 'distanciel';
    const order = [preferred, ...accounts.filter((a) => a !== preferred)].filter((a) => accounts.includes(a));
    try {
      let invoice: Pick<Stripe.Invoice, 'status' | 'amount_paid'> | null = null;
      for (const account of order) {
        invoice = await retrieve(invoiceId, account);
        if (invoice) break;
      }
      if (!invoice) return;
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
  };
  const list = rows || [];
  const batch = Math.max(1, Math.floor(opts.concurrency || 1));
  for (let i = 0; i < list.length; i += batch) {
    await Promise.all(list.slice(i, i + batch).map(handleRow));
  }
  out.touched = [...touched];
  return out;
}

export type RecentPaidSyncReport = {
  inserted: number;
  updated: number;
  /** Lignes « échoué » corrigées ou retirées après relecture de leur facture. */
  reconciledFailed: number;
  touchedStudents: string[];
  errors: string[];
};

/**
 * Synchronisation légère, pensée pour tourner souvent (ouverture d'un écran admin) :
 *  - les factures d'abonnement PAYÉES des derniers jours absentes de la base sont
 *    ajoutées (ou leur ligne « échoué » passe en « réglé ») ;
 *  - toutes les lignes « échoué » sont relues chez Stripe, quel que soit leur âge
 *    (prélèvement passé à la 2ᵉ tentative).
 * Ne touche pas aux abonnements (arrêt après N mensualités : tâche de nuit).
 */
export async function syncRecentPaidInvoices(days = 7): Promise<RecentPaidSyncReport> {
  const report: RecentPaidSyncReport = { inserted: 0, updated: 0, reconciledFailed: 0, touchedStudents: [], errors: [] };
  const touched = new Set<string>();
  const accounts = configuredStripeAccounts();
  const since = Math.floor(Date.now() / 1000) - days * 86400;

  for (const account of accounts) {
    try {
      const stripe = getStripeClient(account, { legacyApi: true });
      const paid: Stripe.Invoice[] = [];
      for await (const invoice of stripe.invoices.list({ status: 'paid', created: { gte: since }, limit: 100 })) {
        if (invoice.id && shouldRecordSubscriptionInvoice(invoice).ok) paid.push(invoice);
        if (paid.length >= 1000) break;
      }
      if (paid.length === 0) continue;

      // Une seule lecture en base : quelles factures sont déjà « réglé » ?
      const done = new Set<string>();
      const ids = paid.map((i) => i.id!);
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabaseAdmin
          .from('paiements')
          .select('stripe_session_id, status')
          .in('stripe_session_id', ids.slice(i, i + 200));
        if (error) throw error;
        for (const r of data || []) if (r.status === 'succeeded') done.add(String(r.stripe_session_id));
      }

      for (const invoice of paid) {
        if (done.has(invoice.id!)) continue;
        try {
          const res = await recordInvoicePayment({ stripe, invoice, status: 'succeeded', stripeAccount: account });
          if (res.action === 'inserted') report.inserted++;
          if (res.action === 'updated') report.updated++;
          if (res.action === 'inserted' || res.action === 'updated') touched.add(res.etudiantId);
        } catch (err: any) {
          report.errors.push(`${invoice.id}: ${err?.message || err}`);
        }
      }
    } catch (err: any) {
      report.errors.push(`${account}: ${err?.message || err}`);
    }
  }

  try {
    // Échecs des 90 derniers jours (Stripe ne retente jamais au-delà), 5 à la fois.
    // La tâche de nuit, elle, relit tous les échecs quel que soit leur âge.
    const sinceIso = new Date(Date.now() - 90 * 86400 * 1000).toISOString();
    const rec = await reconcileFailedInvoicePayments(retrieveInvoiceOrNull, accounts, undefined, {
      sinceIso,
      concurrency: 5,
    });
    report.reconciledFailed = rec.fixed + rec.removed;
    rec.touched.forEach((id) => touched.add(id));
    rec.errors.forEach((e) => report.errors.push(`${e.invoiceId}: ${e.message}`));
  } catch (err: any) {
    report.errors.push(`échecs: ${err?.message || err}`);
  }

  report.touchedStudents = [...touched];
  return report;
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
      const subscriptionId = invoiceSubscriptionId(invoice);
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
