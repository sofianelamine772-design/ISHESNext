/**
 * Rafraîchissement « à la demande » des paiements Stripe d'une famille.
 *
 * Appelé quand un dossier est ouvert (espace admin ou espace élève) : au lieu
 * d'attendre le webhook ou la synchronisation nocturne, le site relit chez
 * Stripe les prélèvements de cette famille et met la base à jour :
 *   1. chaque ligne « échoué » est relue (payée depuis → « réglé », annulée → retirée) ;
 *   2. pour chaque paiement en plusieurs fois, les factures de l'abonnement sont
 *      comparées à la base : une mensualité absente ou en retard d'état est corrigée.
 *
 * Tout est idempotent (clé = identifiant de facture `in_…`) : relancer ne crée
 * jamais de doublon. Une erreur Stripe n'empêche jamais l'affichage du dossier.
 */
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getStripeClient, type StripeAccountId } from '@/lib/stripe-accounts';
import {
  configuredStripeAccounts,
  invoiceRecordStatus,
  isStripeMissingError,
  reconcileFailedInvoicePayments,
  recordInvoicePayment,
  removeVoidedInvoicePayment,
  retrieveInvoiceOrNull,
  shouldRecordSubscriptionInvoice,
} from '@/lib/stripe-invoice-sync';

export type FamilyRefreshResult = {
  /** Au moins une ligne a changé : l'affichage doit être rechargé. */
  changed: boolean;
  /** Lignes « échoué » passées en « réglé ». */
  fixed: number;
  /** Mensualités absentes de la base, ajoutées. */
  inserted: number;
  /** Lignes mises à jour ou retirées (facture annulée). */
  updated: number;
  /** Élèves dont le statut « payé / partiel » doit être recalculé. */
  touched: string[];
  errors: string[];
};

type PaymentRow = {
  id: string;
  etudiant_id: string | null;
  stripe_session_id: string | null;
  stripe_account: string | null;
  status: string | null;
};

/** Accès Stripe, injectable pour les tests. */
export type FamilyRefreshStripe = {
  accounts: StripeAccountId[];
  retrieveInvoice: typeof retrieveInvoiceOrNull;
  /** Abonnement lié à une session Checkout, ou `null` (paiement en une fois / session inconnue). */
  subscriptionOfSession: (sessionId: string, account: StripeAccountId) => Promise<string | null | undefined>;
  listSubscriptionInvoices: (subscriptionId: string, account: StripeAccountId) => Promise<Stripe.Invoice[]>;
  client: (account: StripeAccountId) => Stripe;
};

export function liveFamilyRefreshStripe(): FamilyRefreshStripe {
  const client = (account: StripeAccountId) => getStripeClient(account, { legacyApi: true });
  return {
    accounts: configuredStripeAccounts(),
    retrieveInvoice: retrieveInvoiceOrNull,
    client,
    async subscriptionOfSession(sessionId, account) {
      try {
        const session = await client(account).checkout.sessions.retrieve(sessionId);
        if (session.mode !== 'subscription') return null;
        const raw = (session as { subscription?: string | { id: string } | null }).subscription;
        return typeof raw === 'string' ? raw : raw?.id || null;
      } catch (err) {
        // `undefined` = session introuvable sur ce compte (essayer l'autre).
        if (isStripeMissingError(err)) return undefined;
        throw err;
      }
    },
    async listSubscriptionInvoices(subscriptionId, account) {
      const out: Stripe.Invoice[] = [];
      for await (const invoice of client(account).invoices.list({ subscription: subscriptionId, limit: 100 })) {
        out.push(invoice);
        if (out.length >= 200) break;
      }
      return out;
    },
  };
}

const isCheckoutSession = (id: string | null) => Boolean(id && /^cs_(live|test)_/.test(id));

function accountOrder(preferred: string | null, accounts: StripeAccountId[]): StripeAccountId[] {
  const first: StripeAccountId = preferred === 'presentiel' ? 'presentiel' : 'distanciel';
  return [first, ...accounts.filter((a) => a !== first)].filter((a) => accounts.includes(a));
}

export async function refreshFamilyStripePayments(
  familyIds: string[],
  stripe: FamilyRefreshStripe = liveFamilyRefreshStripe(),
): Promise<FamilyRefreshResult> {
  const result: FamilyRefreshResult = { changed: false, fixed: 0, inserted: 0, updated: 0, touched: [], errors: [] };
  const ids = Array.from(new Set(familyIds.filter(Boolean)));
  if (ids.length === 0) return result;
  const touched = new Set<string>();

  // 1. Lignes « échoué » : relues une à une chez Stripe.
  try {
    const rec = await reconcileFailedInvoicePayments(stripe.retrieveInvoice, stripe.accounts, ids);
    result.fixed += rec.fixed;
    result.updated += rec.removed;
    rec.touched.forEach((id) => touched.add(id));
    rec.errors.forEach((e) => result.errors.push(`${e.invoiceId}: ${e.message}`));
  } catch (err) {
    result.errors.push(`échecs: ${(err as Error)?.message || err}`);
  }

  // 2. Paiements en plusieurs fois : factures de l'abonnement comparées à la base.
  const { data, error } = await supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, stripe_session_id, stripe_account, status')
    .in('etudiant_id', ids);
  if (error) {
    result.errors.push(`paiements: ${error.message}`);
  }
  const rows = (data || []) as PaymentRow[];
  const known = new Map<string, string | null>();
  for (const r of rows) if (r.stripe_session_id) known.set(r.stripe_session_id, r.status);

  // Session Checkout → compte Stripe + élève qui porte ce paiement.
  const sessions = new Map<string, { account: string | null; etudiantId: string | null }>();
  for (const r of rows) {
    if (isCheckoutSession(r.stripe_session_id) && r.status === 'succeeded' && !sessions.has(r.stripe_session_id!)) {
      sessions.set(r.stripe_session_id!, { account: r.stripe_account, etudiantId: r.etudiant_id });
    }
  }

  const seenSubscriptions = new Set<string>();
  for (const [sessionId, owner] of sessions) {
    try {
      let subscriptionId: string | null | undefined;
      let account: StripeAccountId | null = null;
      for (const candidate of accountOrder(owner.account, stripe.accounts)) {
        subscriptionId = await stripe.subscriptionOfSession(sessionId, candidate);
        if (subscriptionId !== undefined) {
          account = candidate;
          break;
        }
      }
      if (!subscriptionId || !account || seenSubscriptions.has(subscriptionId)) continue;
      seenSubscriptions.add(subscriptionId);

      for (const invoice of await stripe.listSubscriptionInvoices(subscriptionId, account)) {
        if (!invoice.id) continue;
        if (invoice.status === 'void') {
          if (known.has(invoice.id) && known.get(invoice.id) !== 'succeeded') {
            const removed = await removeVoidedInvoicePayment(invoice.id);
            if (removed) {
              result.updated++;
              touched.add(removed.etudiantId);
            }
          }
          continue;
        }
        const status = invoiceRecordStatus(invoice);
        if (!status || !shouldRecordSubscriptionInvoice(invoice).ok) continue;
        const current = known.get(invoice.id);
        // Déjà à jour (ou déjà « réglé », qu'on ne dégrade jamais) : rien à faire.
        if (current === status || current === 'succeeded') continue;
        const res = await recordInvoicePayment({
          stripe: stripe.client(account),
          invoice,
          status,
          stripeAccount: account,
          preferredEtudiantId: owner.etudiantId,
        });
        known.set(invoice.id, status);
        if (res.action === 'inserted') {
          result.inserted++;
          touched.add(res.etudiantId);
        } else if (res.action === 'updated') {
          result.updated++;
          if (status === 'succeeded') result.fixed++;
          touched.add(res.etudiantId);
        }
      }
    } catch (err) {
      result.errors.push(`${sessionId.slice(0, 14)}…: ${(err as Error)?.message || err}`);
    }
  }

  result.touched = [...touched];
  result.changed = result.fixed + result.inserted + result.updated > 0;
  return result;
}

/** Anti-rafale : une famille n'est pas relue plus d'une fois par intervalle (par instance serveur). */
const lastRefreshAt = new Map<string, number>();
export const FAMILY_REFRESH_MIN_INTERVAL_MS = 2 * 60 * 1000;

/** Intervalle minimal quand la vérification est demandée par un clic (bouton « Actualiser »). */
export const FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS = 10 * 1000;

export function shouldRefreshFamilyNow(
  key: string,
  now = Date.now(),
  minIntervalMs = FAMILY_REFRESH_MIN_INTERVAL_MS,
): boolean {
  const last = lastRefreshAt.get(key);
  if (last && now - last < minIntervalMs) return false;
  lastRefreshAt.set(key, now);
  if (lastRefreshAt.size > 2000) {
    for (const [k, t] of lastRefreshAt) if (now - t > FAMILY_REFRESH_MIN_INTERVAL_MS) lastRefreshAt.delete(k);
  }
  return true;
}

/** Rend le créneau anti-rafale quand la vérification n'a pas abouti (Stripe injoignable). */
export function releaseFamilyRefresh(key: string) {
  lastRefreshAt.delete(key);
}

export function __resetFamilyRefreshThrottleForTests() {
  lastRefreshAt.clear();
}
