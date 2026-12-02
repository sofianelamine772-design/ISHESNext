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
  const paidCount = (paid?.data || []).filter((inv) => Number(inv?.amount_paid || 0) > 0).length;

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
    const cancelAt = computeInstallmentCancelAt({
      installmentsTotal: total,
      paidInvoiceCount: paidCount,
      currentPeriodStart: subscription.current_period_start,
      currentPeriodEnd: subscription.current_period_end,
    });
    if (cancelAt && (!subscription.cancel_at || Math.abs((subscription.cancel_at || 0) - cancelAt) > 60)) {
      await stripe.subscriptions.update(subscriptionId, { cancel_at: cancelAt });
      return { action: 'cancel_at_set', total, paidCount, voidedInvoiceIds: [] };
    }
  }
  return { action: 'none', total, paidCount, voidedInvoiceIds: [] };
}
