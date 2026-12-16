import Stripe from 'stripe';
import { clerkClient } from '@clerk/nextjs/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { getCurrentAcademicYear } from '@/lib/utils';
import { bumpPriceMetadataKey, getExpectedAmountForChild, PER_CHILD_FORMATION_SLUGS } from '@/lib/pricing';
import { insertPaiementWithStripeAccount } from '@/lib/paiements-insert';
import { canonicalBumpSlugs, canonicalFormationSlug } from '@/lib/formation-aliases';
import type { StripeAccountId } from '@/lib/stripe-accounts';

/** Normalise un email en supprimant le suffixe +xxx avant le @ */
export function getBaseEmail(email: string): string {
  if (!email) return '';
  const [local, domain] = email.toLowerCase().split('@');
  if (!domain) return email.toLowerCase();
  return `${local.split('+')[0]}@${domain}`;
}

async function upsertStudent(params: {
  email: string;
  firstName: string;
  lastName: string;
  phone?: string;
}): Promise<string | null> {
  const { email, firstName, lastName, phone } = params;
  const baseEmail = getBaseEmail(email);

  const { data: existing } = await supabaseAdmin
    .from('etudiants')
    .select('id')
    .eq('email', baseEmail)
    .ilike('first_name', firstName)
    .ilike('last_name', lastName)
    .maybeSingle();

  if (existing) {
    if (phone) {
      await supabaseAdmin.from('etudiants').update({ phone, status: 'actif' }).eq('id', existing.id);
    }
    return existing.id;
  }

  const newId = crypto.randomUUID();
  const { data: newStudent, error } = await supabaseAdmin
    .from('etudiants')
    .insert({
      id: newId,
      email: baseEmail,
      first_name: firstName,
      last_name: lastName,
      phone: phone || '',
      role: 'eleve',
      status: 'actif',
    })
    .select('id')
    .single();

  if (error) {
    console.error('[fulfillment upsertStudent]', error.message);
    return null;
  }

  return newStudent?.id || null;
}

async function resolveFormationUuid(
  formationId: string,
  options?: { strict?: boolean },
): Promise<string | null> {
  if (!formationId) return null;
  formationId = canonicalFormationSlug(formationId);
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      formationId,
    );
  if (isUuid) return formationId;

  const { data } = await supabaseAdmin
    .from('formations')
    .select('id')
    .eq('slug', formationId)
    .maybeSingle();
  if (data) return data.id;
  if (options?.strict) return null;

  const { data: fallback } = await supabaseAdmin
    .from('formations')
    .select('id')
    .eq('slug', 'presentiel-global')
    .maybeSingle();
  return fallback?.id || null;
}

/**
 * Montant dû lu dans les metadata Stripe. 0 est une vraie valeur (inscription
 * offerte) : il ne doit pas retomber sur le prix catalogue.
 */
function readExpectedAmount(metadata: Stripe.Metadata | null | undefined): number | undefined {
  const raw = metadata?.expected_amount;
  if (raw == null || raw === '') return undefined;
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function readBumpUnit(
  metadata: Stripe.Metadata | null | undefined,
  slug: string,
): Promise<number | null> {
  const raw = metadata?.[bumpPriceMetadataKey(slug)] ?? metadata?.[`price_${slug}`];
  if (raw != null && raw !== '') {
    const parsed = parseFloat(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  const { data } = await supabaseAdmin
    .from('formations')
    .select('price')
    .eq('slug', slug)
    .maybeSingle();
  if (!data) return null;
  const price = Number(data.price);
  return Number.isFinite(price) ? price : null;
}

function listOrderBumps(metadata: Stripe.Metadata | null | undefined): string[] {
  return canonicalBumpSlugs((metadata?.order_bump || '').split(','), metadata?.formationId || '');
}

async function upsertInscription(params: {
  studentId: string;
  formationUuid: string;
  classId: string | null;
  academicYear: string;
  expectedAmount?: number;
}): Promise<string | null> {
  const { studentId, formationUuid, academicYear } = params;
  let expectedAmount = params.expectedAmount;
  let resolvedClassId = params.classId;

  // Montant dû figé au moment du paiement. Sans montant transmis par le paiement
  // (anciens liens), on fige le tarif du jour : une baisse de prix plus tard ne
  // modifiera jamais ce qui est dû pour cette inscription.
  if (expectedAmount === undefined) {
    const { data: formation } = await supabaseAdmin
      .from('formations')
      .select('price')
      .eq('id', formationUuid)
      .maybeSingle();
    const price = Number(formation?.price);
    if (Number.isFinite(price) && price > 0) expectedAmount = price;
  }

  if (!resolvedClassId) {
    const { data: activeClasses } = await supabaseAdmin
      .from('classes')
      .select('id, name, external_id')
      .eq('formation_id', formationUuid)
      .eq('is_active', true);

    const { pickCheckoutFallbackClass } = await import('@/lib/checkout-class-fallback');
    const {
      isOfficialDistanceClassId,
      isLeveledDistanceFormationSlug,
    } = await import('@/lib/distance-data');
    const { isOfficialPresentielClass } = await import('@/lib/presentiel-data');
    const picked = pickCheckoutFallbackClass(
      (activeClasses || []).map((classe) => ({
        id: classe.id,
        name: classe.name,
        externalId: classe.external_id,
      })),
      (externalId) => isOfficialDistanceClassId(externalId) || isOfficialPresentielClass(externalId),
    );

    if (picked) {
      resolvedClassId = picked.id;
    } else if ((activeClasses || []).length > 0) {
      // Plusieurs niveaux officiels → on n'affecte pas au hasard (surtout pas une Session).
      resolvedClassId = null;
    } else {
      const { data: formation } = await supabaseAdmin
        .from('formations')
        .select('type, slug')
        .eq('id', formationUuid)
        .maybeSingle();

      // Arabe / Tajwid / Tarbiya distance : jamais de Session générique auto-créée.
      if (
        formation?.type !== 'presentiel' &&
        !isLeveledDistanceFormationSlug(formation?.slug)
      ) {
        const { data: newClass } = await supabaseAdmin
          .from('classes')
          .insert({
            formation_id: formationUuid,
            name: `Session ${new Date().getFullYear()}`,
            type: 'distanciel',
            academic_year: academicYear,
            is_active: true,
          })
          .select('id')
          .maybeSingle();
        if (newClass) resolvedClassId = newClass.id;
      }
    }
  }

  const hasClass = !!resolvedClassId;
  const targetStatus = hasClass ? 'actif' : 'en_attente';

  const { data: existing } = await supabaseAdmin
    .from('inscriptions')
    .select('id, expected_amount')
    .eq('etudiant_id', studentId)
    .eq('formation_id', formationUuid)
    .eq('academic_year', academicYear)
    .maybeSingle();

  if (existing) {
    const updatePayload: Record<string, unknown> = {
      class_id: resolvedClassId || undefined,
      status: targetStatus,
      paid_status: 'paye',
    };
    // Montant venant du paiement : il fait foi. Tarif du jour : seulement s'il n'y en a pas déjà un.
    if (params.expectedAmount !== undefined) updatePayload.expected_amount = params.expectedAmount;
    else if (expectedAmount !== undefined && (existing as { expected_amount?: unknown }).expected_amount == null) {
      updatePayload.expected_amount = expectedAmount;
    }
    await supabaseAdmin.from('inscriptions').update(updatePayload).eq('id', existing.id);
    return existing.id;
  }

  const insertPayload: Record<string, unknown> = {
    etudiant_id: studentId,
    formation_id: formationUuid,
    class_id: resolvedClassId,
    status: targetStatus,
    paid_status: 'paye',
    academic_year: academicYear,
  };
  if (expectedAmount !== undefined) insertPayload.expected_amount = expectedAmount;

  const { data: newIns, error } = await supabaseAdmin
    .from('inscriptions')
    .insert(insertPayload)
    .select('id')
    .single();

  if (error) {
    console.error('[fulfillment upsertInscription]', error.message);
    return null;
  }
  return newIns?.id || null;
}

async function scheduleClassAssignmentEmail(
  email: string,
  firstName: string,
  className: string,
  whatsappLink: string,
) {
  try {
    const { sendClassAssignmentEmail } = await import('@/lib/mail');
    await sendClassAssignmentEmail(email, firstName, className, whatsappLink);
  } catch (err) {
    console.error('[fulfillment] WhatsApp email error:', err);
  }
}

/**
 * Paiement reçu par un ANCIEN lien « Régulariser mon paiement » (paiement séparé).
 * Si la ligne d'origine est une mensualité d'abonnement (`in_…`), la facture
 * Stripe est marquée payée hors Stripe pour qu'elle ne soit JAMAIS prélevée en
 * plus. Si Stripe l'avait déjà encaissée, le double paiement est enregistré et
 * signalé à l'administration (remboursement à faire).
 */
async function settleRegularisation(params: {
  session: Stripe.Checkout.Session;
  stripeAccount: StripeAccountId;
  originalPaymentId: string;
  studentId: string;
}) {
  const { session, stripeAccount, originalPaymentId, studentId } = params;
  const { data: original } = await supabaseAdmin
    .from('paiements')
    .select('id, etudiant_id, inscription_id, stripe_session_id, stripe_account, status, currency')
    .eq('id', originalPaymentId)
    .maybeSingle();
  const originalRef = String(original?.stripe_session_id || '');
  const paidAmount = (session.amount_total || 0) / 100;

  if (!original || !originalRef.startsWith('in_')) {
    await supabaseAdmin
      .from('paiements')
      .update({ status: 'succeeded', stripe_session_id: session.id, error_message: null })
      .eq('id', originalPaymentId);
    return;
  }

  // Déjà enregistré (événement Stripe rejoué) : rien à refaire.
  const { data: already } = await supabaseAdmin.from('paiements').select('id').eq('stripe_session_id', session.id).limit(1);
  if (already && already.length > 0) return;

  const { settleInvoicePaidElsewhere } = await import('@/lib/stripe-invoice-sync');
  let outcome: Awaited<ReturnType<typeof settleInvoicePaidElsewhere>>['outcome'] = 'missing';
  try {
    const preferred: StripeAccountId = original.stripe_account === 'presentiel' ? 'presentiel' : original.stripe_account === 'distanciel' ? 'distanciel' : stripeAccount;
    outcome = (await settleInvoicePaidElsewhere(originalRef, preferred)).outcome;
  } catch (err) {
    console.error('[fulfillment] regularisation : facture non marquée payée', originalRef, err);
    const { logSystemError } = await import('@/lib/error-logger');
    await logSystemError(
      'Régularisation Stripe',
      new Error(`Facture ${originalRef} réglée par ${session.id} mais pas marquée payée chez Stripe : à marquer « payée hors Stripe » pour éviter un 2e prélèvement.`),
    );
  }

  if (outcome === 'already_paid' || outcome === 'void') {
    // Stripe avait déjà prélevé cette mensualité (ou la facture a été annulée car
    // plus due) : le paiement par lien est en trop. Il est enregistré à part
    // (visible dans le dossier) et signalé pour remboursement.
    if (outcome === 'already_paid') {
      await supabaseAdmin.from('paiements').update({ status: 'succeeded', error_message: null }).eq('id', original.id);
    }
    const why = outcome === 'already_paid'
      ? `la mensualité ${originalRef} avait déjà été prélevée par Stripe`
      : `la facture ${originalRef} avait été annulée (plus due)`;
    await insertPaiementWithStripeAccount({
      inscription_id: original.inscription_id || null,
      etudiant_id: original.etudiant_id || studentId,
      stripe_session_id: session.id,
      amount: paidAmount,
      currency: String(session.currency || original.currency || 'eur').toUpperCase(),
      status: 'succeeded',
      error_message: `Paiement en trop : ${why} — à rembourser.`,
      stripe_account: stripeAccount,
    });
    const { logSystemError } = await import('@/lib/error-logger');
    await logSystemError(
      'Régularisation Stripe',
      new Error(`Paiement en trop : ${why}, et le parent a aussi payé par le lien ${session.id} (${paidAmount} €). Rembourser ${session.id}.`),
    );
    return;
  }

  // Facture marquée payée hors Stripe (ou introuvable) : la ligne d'origine est réglée.
  await supabaseAdmin
    .from('paiements')
    .update({ status: 'succeeded', error_message: `Réglé par lien de régularisation (${session.id})` })
    .eq('id', original.id);
}

export type FulfillCheckoutResult = {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  payerEmail: string;
  studentIds: string[];
  sessionId: string;
  stripeAccount: StripeAccountId;
};

/**
 * Même logique que le webhook `checkout.session.completed`.
 * Utilisé par le webhook et par la récupération admin des paiements manqués.
 */
export async function fulfillCheckoutSession(params: {
  session: Stripe.Checkout.Session;
  stripeAccount: StripeAccountId;
  /** Si true, n’envoie pas mails / invitation Clerk (dry-run partiel). */
  skipSideEffects?: boolean;
}): Promise<FulfillCheckoutResult> {
  const { session, stripeAccount, skipSideEffects = false } = params;
  const sessionId = session.id;

  if (session.payment_status !== 'paid') {
    return {
      ok: false,
      skipped: true,
      reason: `payment_status=${session.payment_status}`,
      payerEmail: '',
      studentIds: [],
      sessionId,
      stripeAccount,
    };
  }

  const payerEmail = getBaseEmail(
    session.metadata?.email || session.customer_details?.email || '',
  );
  const telephone = session.metadata?.telephone || '';
  const formationId = session.metadata?.formationId || '';
  const isRenewal = session.metadata?.isRenewal === 'true';
  const renewalYear = session.metadata?.renewalYear || getCurrentAcademicYear();
  const academicYear = getCurrentAcademicYear();
  const clerkUserId = session.metadata?.clerkUserId || null;
  const isRegularisation = session.metadata?.type === 'regularisation';

  const formationUuid = await resolveFormationUuid(formationId);
  const studentIds: string[] = [];

  if (isRegularisation) {
    const studentId = session.metadata?.clerkUserId;
    if (studentId) {
      const { data: student } = await supabaseAdmin
        .from('etudiants')
        .select('email')
        .eq('id', studentId)
        .maybeSingle();

      const originalPaymentId = session.metadata?.originalPaymentId;
      if (originalPaymentId) {
        await settleRegularisation({ session, stripeAccount, originalPaymentId, studentId });
      }

      // Statut « payé / partiel » recalculé pour toute la famille à partir des
      // montants réels (une mensualité régularisée ne solde pas toute l'année).
      if (student?.email) {
        const baseEmail = getBaseEmail(student.email);
        const { data: familyMembers } = await supabaseAdmin
          .from('etudiants')
          .select('id')
          .eq('email', baseEmail);
        const ids = Array.from(new Set([studentId, ...(familyMembers || []).map((m) => m.id)]));
        try {
          const { syncStudentPaidStatus } = await import('@/app/actions/students');
          for (const id of ids) await syncStudentPaidStatus(id);
        } catch (err) {
          console.error('[fulfillment] regularisation paid status', err);
        }
      }
    }
    return {
      ok: true,
      payerEmail,
      studentIds: studentId ? [studentId] : [],
      sessionId,
      stripeAccount,
    };
  }

  const {
    takePromoFromAmount,
    resolveSessionPromoDiscountEuros,
  } = await import('@/lib/stripe-promo');
  // Une seule « cagnotte » promo pour tout le panier (enfants + options).
  const remainingPromo = { current: resolveSessionPromoDiscountEuros(session) };

  if (isRenewal) {
    const studentId = session.metadata?.studentId;
    if (studentId && formationUuid) {
      const expectedAmount = takePromoFromAmount(
        readExpectedAmount(session.metadata),
        remainingPromo,
      );
      const insId = await upsertInscription({
        studentId,
        formationUuid,
        classId: null,
        academicYear: renewalYear,
        expectedAmount,
      });
      if (insId) studentIds.push(studentId);
    }
  } else {
    const childrenCount = parseInt(session.metadata?.childrenCount || '0', 10);

    if (childrenCount > 0) {
      for (let i = 0; i < childrenCount; i++) {
        const firstName = session.metadata?.[`child_${i}_first`] || '';
        const lastName = session.metadata?.[`child_${i}_last`] || '';
        const classId = session.metadata?.[`child_${i}_classId`] || null;
        if (!firstName || !lastName) continue;

        const studentId = await upsertStudent({
          email: payerEmail,
          firstName,
          lastName,
          phone: telephone,
        });
        if (!studentId || !formationUuid) continue;

        if (classId && !skipSideEffects) {
          const { data: classData } = await supabaseAdmin
            .from('classes')
            .select('name, whatsapp_link')
            .eq('id', classId)
            .maybeSingle();
          if (classData?.whatsapp_link) {
            await scheduleClassAssignmentEmail(
              payerEmail,
              firstName,
              classData.name || 'Votre classe',
              classData.whatsapp_link,
            );
          }
        }

        const baseExpected =
          readExpectedAmount(session.metadata);
        const siblingDiscount =
          parseFloat(session.metadata?.sibling_discount || '0') || 0;
        const rawExpected =
          baseExpected !== undefined
            ? siblingDiscount > 0
              ? getExpectedAmountForChild(baseExpected, i, childrenCount)
              : baseExpected
            : undefined;
        const expectedAmount = takePromoFromAmount(rawExpected, remainingPromo);
        const insId = await upsertInscription({
          studentId,
          formationUuid,
          classId: classId || null,
          academicYear,
          expectedAmount,
        });
        if (insId) studentIds.push(studentId);

        const orderBumps = listOrderBumps(session.metadata);
        for (const bumpId of orderBumps) {
          const perChild = PER_CHILD_FORMATION_SLUGS.has(bumpId);
          if (!perChild && i !== 0) continue;

          const bumpUuid = await resolveFormationUuid(bumpId, { strict: true });
          if (!bumpUuid) continue;
          const unit = await readBumpUnit(session.metadata, bumpId);
          if (unit == null) continue;

          await upsertInscription({
            studentId,
            formationUuid: bumpUuid,
            classId: null,
            academicYear,
            expectedAmount: takePromoFromAmount(unit, remainingPromo),
          });
        }
      }
    } else {
      const firstName = session.metadata?.first_name || '';
      const lastName = session.metadata?.last_name || '';
      const classId = session.metadata?.classId || null;

      if (firstName && lastName) {
        const studentId = await upsertStudent({
          email: payerEmail,
          firstName,
          lastName,
          phone: telephone,
        });
        if (studentId && formationUuid) {
          if (classId && !skipSideEffects) {
            const { data: classData } = await supabaseAdmin
              .from('classes')
              .select('name, whatsapp_link')
              .eq('id', classId)
              .maybeSingle();
            if (classData?.whatsapp_link) {
              await scheduleClassAssignmentEmail(
                payerEmail,
                firstName,
                classData.name || 'Votre classe',
                classData.whatsapp_link,
              );
            }
          }

          const expectedAmount = takePromoFromAmount(
            readExpectedAmount(session.metadata),
            remainingPromo,
          );
          const insId = await upsertInscription({
            studentId,
            formationUuid,
            classId: classId || null,
            academicYear,
            expectedAmount,
          });
          if (insId) studentIds.push(studentId);

          const orderBumps = listOrderBumps(session.metadata);
          for (const bumpId of orderBumps) {
            const bumpUuid = await resolveFormationUuid(bumpId, { strict: true });
            if (!bumpUuid) continue;
            const unit = await readBumpUnit(session.metadata, bumpId);
            if (unit == null) continue;
            await upsertInscription({
              studentId,
              formationUuid: bumpUuid,
              classId: null,
              academicYear,
              expectedAmount: takePromoFromAmount(unit, remainingPromo),
            });
          }
        }
      }
    }
  }

  if (studentIds.length === 0) {
    return {
      ok: false,
      reason:
        'Aucun élève créé — metadata checkout incomplète (prénom/nom/formation).',
      payerEmail,
      studentIds: [],
      sessionId,
      stripeAccount,
    };
  }

  const { data: existingPayment } = await supabaseAdmin
    .from('paiements')
    .select('id')
    .eq('stripe_session_id', session.id)
    .maybeSingle();

  // Inscription offerte (0 €, hors Stripe) : pas de ligne de paiement.
  const isFreeRegistration = (session.amount_total || 0) <= 0 && String(session.id).startsWith('free_');

  if (!existingPayment && !isFreeRegistration) {
    const { buildPromoPaymentNote } = await import('@/lib/stripe-promo');
    const promoNote = buildPromoPaymentNote(session);

    await insertPaiementWithStripeAccount({
      etudiant_id: studentIds[0],
      stripe_session_id: session.id,
      amount: (session.amount_total || 0) / 100,
      currency: (session.currency || 'eur').toUpperCase(),
      status: 'succeeded',
      stripe_account: stripeAccount,
      ...(promoNote ? { error_message: promoNote } : {}),
    });
  }

  if (clerkUserId) {
    for (const sid of studentIds) {
      await supabaseAdmin
        .from('etudiants')
        .update({ clerk_user_id: clerkUserId })
        .eq('id', sid)
        .is('clerk_user_id', null);
    }
  }

  if (!skipSideEffects) {
    if (payerEmail && !clerkUserId) {
      try {
        const client = await clerkClient();
        await client.invitations.createInvitation({
          emailAddress: payerEmail,
          ignoreExisting: true,
        });
      } catch (inviteErr: any) {
        if (inviteErr?.errors?.[0]?.code !== 'form_identifier_exists') {
          console.error('[fulfillment Clerk invite]', inviteErr);
        }
      }
    }

    try {
      const { syncStudentPaidStatus } = await import('@/app/actions/students');
      await syncStudentPaidStatus(studentIds[0]);
    } catch (e) {
      console.error('[fulfillment syncPaid]', e);
    }

    try {
      const {
        maybeSendPresentielRentreeEmail,
        maybeSendPresentielFournituresEmail,
        maybeSendDistancielRentreeEmail,
      } = await import('@/lib/mail');
      const { collectCheckoutClassRefs, getFournituresKindsToSend } = await import(
        '@/lib/presentiel-fournitures-email'
      );

      let formationType: string | null = null;
      if (formationUuid) {
        const { data: form } = await supabaseAdmin
          .from('formations')
          .select('type')
          .eq('id', formationUuid)
          .maybeSingle();
        formationType = form?.type || null;
      }

      await maybeSendPresentielRentreeEmail(payerEmail, formationId, formationType);
      await maybeSendDistancielRentreeEmail(payerEmail, formationId, formationType);

      const classRefs = collectCheckoutClassRefs(session.metadata);
      let kinds = getFournituresKindsToSend(classRefs);
      const isPresentiel =
        formationId === 'presentiel-global' || formationType === 'presentiel';
      let forceKinds;
      if (isPresentiel && kinds.length === 0) {
        forceKinds = ['prepa', 'elem'] as const;
      }
      await maybeSendPresentielFournituresEmail(payerEmail, {
        classRefs,
        forceKinds: forceKinds as any,
      });
    } catch (e) {
      console.error('[fulfillment mails]', e);
    }

    if (!isRenewal) {
      try {
        const { sendAdminNewStudentNotificationEmail } = await import('@/lib/mail');
        const studentName = session.metadata?.first_name
          ? `${session.metadata.first_name} ${session.metadata.last_name || ''}`
          : session.metadata?.child_0_first
            ? `${session.metadata.child_0_first} ${session.metadata.child_0_last || ''} (+ famille)`
            : 'Nouvel élève';
        const amountStr = `${((session.amount_total || 0) / 100).toFixed(2)} ${
          session.currency?.toUpperCase() || 'EUR'
        }`;
        let formationTitle = formationId;
        if (formationUuid) {
          const { data: form } = await supabaseAdmin
            .from('formations')
            .select('title')
            .eq('id', formationUuid)
            .maybeSingle();
          if (form?.title) formationTitle = form.title;
        }
        await sendAdminNewStudentNotificationEmail({
          studentName,
          studentEmail: payerEmail,
          phone: telephone,
          formation: formationTitle,
          amountStr,
        });
      } catch (e) {
        console.error('[fulfillment admin mail]', e);
      }
    }
  }

  return {
    ok: true,
    payerEmail,
    studentIds,
    sessionId,
    stripeAccount,
  };
}

/**
 * Cherche une session checkout payée pour un email sur un compte Stripe.
 */
export async function findPaidCheckoutSessionsForEmail(
  stripe: Stripe,
  email: string,
  opts?: { limit?: number; createdGte?: number },
): Promise<Stripe.Checkout.Session[]> {
  const needle = getBaseEmail(email);
  const limit = opts?.limit ?? 40;
  const sessions = await stripe.checkout.sessions.list({
    limit,
    ...(opts?.createdGte ? { created: { gte: opts.createdGte } } : {}),
  });

  return sessions.data.filter((s) => {
    if (s.payment_status !== 'paid') return false;
    const e = getBaseEmail(
      s.metadata?.email || s.customer_details?.email || s.customer_email || '',
    );
    return e === needle;
  });
}
