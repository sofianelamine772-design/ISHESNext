import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import {
  constructStripeWebhookEvent,
  getStripeClient,
  normalizeStoredStripeAccount,
  type StripeAccountId,
} from '@/lib/stripe-accounts';
import { fulfillCheckoutSession } from '@/lib/stripe-checkout-fulfillment';

export async function POST(req: Request) {
  const body = await req.text();
  const headerList = await headers();
  const signature = headerList.get('stripe-signature') as string;

  let event: Stripe.Event;
  let stripeAccount: StripeAccountId = 'distanciel';

  try {
    const verified = constructStripeWebhookEvent(body, signature);
    event = verified.event;
    stripeAccount = verified.account;
  } catch (err: any) {
    console.error(`Webhook Error: ${err.message}`);
    try {
      const { logSystemError } = await import('@/lib/error-logger');
      await logSystemError('Stripe Webhook Signature', err);
    } catch {}
    return new NextResponse(`Webhook Error: ${err.message}`, { status: 400 });
  }

  const metaAccount = (event.data.object as any)?.metadata?.stripe_account;
  if (metaAccount === 'presentiel' || metaAccount === 'distanciel') {
    stripeAccount = normalizeStoredStripeAccount(metaAccount);
  }
  const stripe = getStripeClient(stripeAccount, { legacyApi: true });

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const result = await fulfillCheckoutSession({ session, stripeAccount });
      console.log(
        `[WEBHOOK] fulfill ${session.id}: ok=${result.ok} students=${result.studentIds.length} email=${result.payerEmail} reason=${result.reason || ''}`,
      );

      // Paiement en N fois : la date de fin est posée dans Stripe dès la 1re
      // échéance, pour que l'abonnement s'arrête tout seul même si le site
      // ne reçoit plus aucun événement ensuite.
      const rawSub = (session as any).subscription;
      const subscriptionId = typeof rawSub === 'string' ? rawSub : rawSub?.id || null;
      if (session.mode === 'subscription' && subscriptionId) {
        try {
          const { enforceInstallmentStop } = await import('@/lib/stripe-subscription-stop');
          const stop = await enforceInstallmentStop(stripe as any, subscriptionId);
          console.log(`[WEBHOOK] Abonnement ${subscriptionId} : ${stop.action} (${stop.paidCount}/${stop.total}) dès l'inscription.`);
        } catch (subErr) {
          console.error('[WEBHOOK sub cancel_at (checkout) error]', subErr);
        }
      }
    }

    // Facture annulée dans Stripe : un éventuel « échoué » affiché n'est plus dû.
    if (event.type === 'invoice.voided') {
      const invoice = event.data.object as Stripe.Invoice;
      const { removeVoidedInvoicePayment } = await import('@/lib/stripe-invoice-sync');
      const removed = invoice.id ? await removeVoidedInvoicePayment(invoice.id) : null;
      if (removed?.etudiantId) {
        const { syncStudentPaidStatus } = await import('@/app/actions/students');
        await syncStudentPaidStatus(removed.etudiantId);
      }
      console.log(`[WEBHOOK] invoice ${invoice.id} annulée → ${removed ? 'ligne retirée' : 'rien à retirer'}`);
    }

    // Prélèvement d'une mensualité : réussi (`invoice.payment_succeeded` ou
    // `invoice.paid`, selon ce que le compte Stripe envoie) ou refusé.
    // Les deux événements « réussi » peuvent arriver ensemble : l'enregistrement
    // est idempotent (clé = identifiant de facture), jamais de doublon.
    const invoiceSuccessEvent =
      event.type === 'invoice.payment_succeeded' || event.type === 'invoice.paid';
    if (invoiceSuccessEvent || event.type === 'invoice.payment_failed') {
      let invoice = event.data.object as Stripe.Invoice;
      // La facture est relue chez Stripe : on obtient son état du moment (un refus
      // suivi d'une nouvelle tentative réussie peut arriver dans le désordre) et
      // un format stable, quelle que soit la version d'API du point de terminaison.
      try {
        if (invoice.id) {
          const fresh = await (stripe as any).invoices.retrieve(invoice.id);
          if (fresh?.id === invoice.id) invoice = fresh as Stripe.Invoice;
        }
      } catch (readErr) {
        console.warn(`[WEBHOOK] relecture facture ${invoice.id} impossible, données de l'événement utilisées`, readErr);
      }

      const invoicePaid = invoiceSuccessEvent || invoice.status === 'paid';
      const status = invoicePaid ? 'succeeded' : 'failed';
      const { recordInvoicePayment, removeVoidedInvoicePayment } = await import('@/lib/stripe-invoice-sync');
      const { enforceInstallmentStop } = await import('@/lib/stripe-subscription-stop');

      const rawSub =
        (invoice as any).subscription ?? (invoice as any).parent?.subscription_details?.subscription;
      const subscriptionId =
        typeof rawSub === 'string' ? rawSub : rawSub?.id || null;

      // Refus sur une facture annulée entre-temps : rien n'est dû, rien à afficher.
      if (status === 'failed' && invoice.status === 'void') {
        const removed = invoice.id ? await removeVoidedInvoicePayment(invoice.id) : null;
        if (removed?.etudiantId) {
          const { syncStudentPaidStatus } = await import('@/app/actions/students');
          await syncStudentPaidStatus(removed.etudiantId);
        }
        return new NextResponse(null, { status: 200 });
      }

      // Échec sur un abonnement déjà soldé (N mensualités payées) : ce
      // prélèvement n'est pas dû. On arrête l'abonnement, on annule la facture,
      // et on n'enregistre ni échec ni relance.
      if (status === 'failed' && subscriptionId) {
        try {
          const stop = await enforceInstallmentStop(stripe as any, subscriptionId);
          if (stop.action === 'cancelled' && stop.voidedInvoiceIds.includes(invoice.id!)) {
            const removed = await removeVoidedInvoicePayment(invoice.id!);
            console.log(
              `[WEBHOOK] Facture ${invoice.id} annulée : abonnement ${subscriptionId} déjà soldé (${stop.paidCount}/${stop.total}).`,
            );
            if (removed?.etudiantId) {
              const { syncStudentPaidStatus } = await import('@/app/actions/students');
              await syncStudentPaidStatus(removed.etudiantId);
            }
            return new NextResponse(null, { status: 200 });
          }
        } catch (stopErr) {
          console.error('[WEBHOOK sub stop (failed) error]', stopErr);
        }
      }

      const result = await recordInvoicePayment({ stripe, invoice, status, stripeAccount });
      console.log(`[WEBHOOK] invoice ${invoice.id} ${status} → ${result.action}${'reason' in result ? ` (${result.reason})` : ''}`);

      // Ne pas alerter pour les skips volontaires (1× Checkout, 1er mois abo).
      const intentionalSkip =
        result.action === 'skipped' &&
        (invoice.billing_reason === 'subscription_create' ||
          String('reason' in result ? result.reason : '').includes('hors abonnement') ||
          String('reason' in result ? result.reason : '').includes('subscription_create'));
      if (result.action === 'skipped' && !intentionalSkip) {
        const { logSystemError } = await import('@/lib/error-logger');
        await logSystemError(
          'Stripe Webhook Invoice',
          new Error(`Facture ${invoice.id} (${status}, ${stripeAccount}) non enregistrée : ${'reason' in result ? result.reason : ''}`),
        );
      }

      // Prélèvement refusé : le site n'envoie AUCUN e-mail ni lien de paiement.
      // Stripe relance seul (nouvelles tentatives + ses propres e-mails). Un lien
      // de paiement séparé pouvait faire débiter le parent deux fois : une fois
      // par le lien, une fois par la nouvelle tentative de Stripe.
      if (result.action === 'inserted' || result.action === 'updated') {
        const { syncStudentPaidStatus } = await import('@/app/actions/students');
        await syncStudentPaidStatus(result.etudiantId);
      }

      if (invoicePaid && subscriptionId) {
        try {
          const stop = await enforceInstallmentStop(stripe as any, subscriptionId);
          if (stop.action !== 'none') {
            console.log(`[WEBHOOK] Abonnement ${subscriptionId} : ${stop.action} (${stop.paidCount}/${stop.total}).`);
          }
        } catch (subErr) {
          console.error('[WEBHOOK sub cancel error]', subErr);
        }
      }
    }

    return new NextResponse(null, { status: 200 });
  } catch (err: any) {
    console.error('[WEBHOOK] Unhandled error:', err);
    try {
      const { logSystemError } = await import('@/lib/error-logger');
      await logSystemError('Stripe Webhook Handler', err);
    } catch {}
    return new NextResponse('Webhook handler error', { status: 500 });
  }
}
