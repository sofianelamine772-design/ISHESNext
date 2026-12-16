/**
 * Arrêt des mensualités Stripe après N prélèvements réussis.
 * 1) Pose un `cancel_at` natif (filet si un webhook futur manque)
 * 2) Annule dès que le compteur de factures payées atteint N
 */

export function computeInstallmentCancelAt(params: {
  installmentsTotal: number;
  paidInvoiceCount: number;
  currentPeriodStart: number;
  currentPeriodEnd: number;
  nowSeconds?: number;
}): number | null {
  const total = Math.round(Number(params.installmentsTotal) || 0);
  const paid = Math.max(0, Math.round(Number(params.paidInvoiceCount) || 0));
  if (!(total > 0)) return null;

  const periodStart = Number(params.currentPeriodStart) || 0;
  const periodEnd = Number(params.currentPeriodEnd) || 0;
  const periodLength = periodEnd - periodStart;
  if (!(periodLength > 0)) return null;

  // Fin de la N-ème période à partir du début de la période courante
  // (on est dans la période `paid` après encaissement de la facture `paid`).
  const periodsRemainingAfterCurrent = Math.max(0, total - paid);
  return periodEnd + periodsRemainingAfterCurrent * periodLength;
}

/**
 * Ajoute `months` mois calendaires à un horodatage (secondes, UTC), comme Stripe
 * pour une facturation mensuelle : même jour et même heure que la date d'ancrage,
 * ramené au dernier jour du mois quand ce jour n'existe pas (31 → 28/29/30).
 */
export function addBillingMonths(anchorSeconds: number, months: number): number {
  const d = new Date(anchorSeconds * 1000);
  const day = d.getUTCDate();
  const targetMonthIndex = d.getUTCMonth() + months;
  const year = d.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
  const month = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Math.floor(
    Date.UTC(year, month, Math.min(day, lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) / 1000,
  );
}

/**
 * Marge avant la date de prélèvement qui ne doit jamais avoir lieu : l'abonnement
 * s'arrête 12 h AVANT, pour qu'aucun écart d'heure ne déclenche une facture de trop.
 */
export const INSTALLMENT_STOP_MARGIN_SECONDS = 12 * 3600;

/**
 * Date d'arrêt exacte (calendrier réel, pas « 30 jours ») : juste avant le
 * prélèvement qui suivrait la dernière mensualité due.
 *
 * Période courante = n-ième période depuis l'ancrage ; `paid` mensualités payées.
 * Mensualités restant à prélever (si toutes passent) : `total - paid`, la
 * prochaine au début de la période suivante. Le prélèvement à empêcher tombe
 * donc `total - paid` mois après la fin de la période courante.
 */
export function computeInstallmentStopAt(params: {
  installmentsTotal: number;
  paidInvoiceCount: number;
  currentPeriodStart: number;
  currentPeriodEnd: number;
  /** `billing_cycle_anchor` de l'abonnement Stripe (jour/heure des prélèvements). */
  billingCycleAnchor?: number | null;
}): number | null {
  const total = Math.round(Number(params.installmentsTotal) || 0);
  const paid = Math.max(0, Math.round(Number(params.paidInvoiceCount) || 0));
  if (!(total > 0) || paid >= total) return null;
  const periodStart = Number(params.currentPeriodStart) || 0;
  const periodEnd = Number(params.currentPeriodEnd) || 0;
  if (!(periodEnd > periodStart)) return null;
  const remaining = total - paid;

  const anchor = Number(params.billingCycleAnchor) || 0;
  if (anchor > 0 && anchor <= periodStart) {
    // Index (depuis l'ancrage) de la période courante : la plus grande k telle
    // que ancrage + k mois <= début de période (tolérance d'une journée).
    let k = 0;
    while (k < 600 && addBillingMonths(anchor, k + 1) <= periodStart + 86400) k++;
    return addBillingMonths(anchor, k + 1 + remaining) - INSTALLMENT_STOP_MARGIN_SECONDS;
  }
  // Pas d'ancrage exploitable : mois calendaires à partir de la fin de période.
  return addBillingMonths(periodEnd, remaining) - INSTALLMENT_STOP_MARGIN_SECONDS;
}

/** Facture comptée comme une mensualité réellement réglée (prélevée ou marquée payée à la main). */
export function isPaidInstallmentInvoice(
  inv: { status?: string | null; amount_paid?: number | null; paid_out_of_band?: boolean | null; total?: number | null; amount_due?: number | null } | null | undefined,
): boolean {
  if (!inv || (inv.status && inv.status !== 'paid')) return false;
  if (Number(inv.amount_paid || 0) > 0) return true;
  // Marquée « payée hors Stripe » (espèces, virement, lien de régularisation) :
  // `amount_paid` peut rester à 0 ; elle compte si la facture n'était pas gratuite.
  return inv.paid_out_of_band === true && Number(inv.total ?? inv.amount_due ?? 0) > 0;
}

export function shouldCancelSubscriptionNow(params: {
  installmentsTotal: number;
  paidInvoiceCount: number;
}): boolean {
  const total = Math.round(Number(params.installmentsTotal) || 0);
  const paid = Math.round(Number(params.paidInvoiceCount) || 0);
  return total > 0 && paid >= total;
}

/**
 * Applique la règle « N mensualités puis arrêt » sur un abonnement Stripe :
 * - si N factures sont déjà payées : annule l'abonnement et annule (void) les
 *   factures encore ouvertes — un prélèvement au-delà de N n'est jamais dû ;
 * - sinon, pose un `cancel_at` natif (filet si un webhook futur manque).
 *
 * Utilisé par le webhook ET par la synchronisation quotidienne, pour qu'un
 * webhook raté (ex. panne) ne laisse jamais tourner un abonnement soldé.
 */
export type InstallmentStopClient = {
  subscriptions: {
    retrieve: (id: string) => Promise<any>;
    cancel: (id: string) => Promise<any>;
    update: (id: string, params: Record<string, unknown>) => Promise<any>;
  };
  invoices: {
    list: (params: Record<string, unknown>) => Promise<{ data: any[] }>;
    voidInvoice: (id: string) => Promise<any>;
  };
};

export type InstallmentStopResult = {
  action: 'none' | 'cancelled' | 'cancel_at_set';
  total: number | null;
  paidCount: number;
  voidedInvoiceIds: string[];
};

export async function enforceInstallmentStop(
  stripe: InstallmentStopClient,
  subscriptionId: string,
): Promise<InstallmentStopResult> {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const total = parseInt(String(subscription?.metadata?.installments_total || ''), 10);
  if (!Number.isFinite(total) || total <= 0) {
    return { action: 'none', total: null, paidCount: 0, voidedInvoiceIds: [] };
  }

  const paid = await stripe.invoices.list({ subscription: subscriptionId, status: 'paid', limit: 100 });
  const paidCount = (paid?.data || []).filter(isPaidInstallmentInvoice).length;

  if (shouldCancelSubscriptionNow({ installmentsTotal: total, paidInvoiceCount: paidCount })) {
    if (subscription.status !== 'canceled' && subscription.status !== 'incomplete_expired') {
      await stripe.subscriptions.cancel(subscriptionId);
    }
    const open = await stripe.invoices.list({ subscription: subscriptionId, status: 'open', limit: 100 });
    const voidedInvoiceIds: string[] = [];
    for (const inv of open?.data || []) {
      await stripe.invoices.voidInvoice(inv.id);
      voidedInvoiceIds.push(inv.id);
    }
    return { action: 'cancelled', total, paidCount, voidedInvoiceIds };
  }

  if (subscription.status === 'active' || subscription.status === 'trialing') {
    const cancelAt = computeInstallmentStopAt({
      installmentsTotal: total,
      paidInvoiceCount: paidCount,
      currentPeriodStart: subscription.current_period_start,
      currentPeriodEnd: subscription.current_period_end,
      billingCycleAnchor: subscription.billing_cycle_anchor,
    });
    if (cancelAt && (!subscription.cancel_at || Math.abs((subscription.cancel_at || 0) - cancelAt) > 60)) {
      // Sans prorata : l'arrêt ne crée ni crédit ni facture supplémentaire.
      await stripe.subscriptions.update(subscriptionId, { cancel_at: cancelAt, proration_behavior: 'none' });
      return { action: 'cancel_at_set', total, paidCount, voidedInvoiceIds: [] };
    }
  }
  return { action: 'none', total, paidCount, voidedInvoiceIds: [] };
}
