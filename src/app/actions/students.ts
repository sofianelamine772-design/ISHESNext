
"use server";

import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type Stripe from "stripe";
import { currentUser, auth, clerkClient } from "@clerk/nextjs/server";
import { isAdminEmail } from "@/lib/auth-utils";
import { logSystemError } from "@/lib/error-logger";
import { sendWelcomeEmail, sendPaymentReminderEmail } from "@/lib/mail";
import { getCurrentAcademicYear } from "@/lib/utils";
import { getPresentielCapacityLimit, isOfficialPresentielClass, presentielHoursLabel, resolvePresentielClassName } from "@/lib/presentiel-data";
import { isOfficialDistanceClassId } from "@/lib/distance-data";
import { clerkInviteErrorMessage, clerkInviteRedirectUrl, isInvitableEmail, normalizeInviteEmail, resolveProductionAppUrl } from "@/lib/clerk-invite-families";
import { getFournituresPublicDocs } from "@/lib/presentiel-fournitures-email";
import { getDistancielRentreePublicDocs } from "@/lib/distanciel-rentree";
import { pickBillingInscriptions, pickBillingPayments, sumSucceededBillingPayments, resolveBillingExpectedAmount, unwrapRelation, resolveInscriptionPaidStatus, inscriptionGrantsStudentAccess, isLiveStripePayment, isManualBillingPayment, billingTotalsForStudent, isFormationEnseignante } from "@/lib/pricing";
import {
  getStripeClient,
  normalizeStoredStripeAccount,
  resolveStripeAccount,
} from "@/lib/stripe-accounts";

export async function registerStudentAction(formData: {
  prenom: string;
  nom: string;
  email: string;
  telephone: string;
  niveau: string;
  planId: string;
  parentPrenom?: string;
  parentNom?: string;
  classId?: string;
}) {
  console.log("Starting registration for:", formData.email, "Plan:", formData.planId);
  try {
    console.log("Supabase URL Check:", process.env.NEXT_PUBLIC_SUPABASE_URL ? "OK" : "MISSING");
    console.log("Supabase Key Check:", process.env.SUPABASE_SERVICE_ROLE_KEY ? "OK" : "MISSING");

    // 1. Enregistre/Met à jour l'étudiant
    let studentId = `temp_${Date.now()}`;

    console.log("Checking if student exists for email:", formData.email);
    const { data: existingStudent, error: fetchError } = await supabaseAdmin
      .from('etudiants')
      .select('id, status')
      .ilike('email', formData.email)
      .ilike('first_name', formData.prenom)
      .ilike('last_name', formData.nom)
      .maybeSingle();

    if (fetchError) {
      console.error("Fetch existing student error details:", fetchError);
      throw new Error(`Supabase Fetch Error: ${fetchError.message}`);
    }
    console.log("Existing student check result:", existingStudent ? "Found" : "Not found");

    if (existingStudent) {
      studentId = existingStudent.id;
      const { error: updateError } = await supabaseAdmin
        .from('etudiants')
        .update({
          first_name: formData.prenom,
          last_name: formData.nom,
          phone: formData.telephone,
          // Ne pas rétrograder le statut d'un étudiant déjà actif
          ...(existingStudent.status !== 'actif' && existingStudent.status !== 'valide' && { status: 'en_attente' })
        })
        .eq('id', studentId);

      if (updateError) {
        console.error("Student Update Error:", updateError);
        throw updateError;
      }
    } else {
      const { error: insertError } = await supabaseAdmin
        .from('etudiants')
        .insert({
          id: studentId,
          email: formData.email,
          first_name: formData.prenom,
          last_name: formData.nom,
          phone: formData.telephone,
          status: 'en_attente'
        });

      if (insertError) {
        console.error("Student Insert Error:", insertError);
        throw insertError;
      }
    }

    // 2. Récupère ou crée la formation
    let { data: formation, error: fFetchError } = await supabaseAdmin
      .from('formations')
      .select('id, price, slug')
      .eq('slug', formData.planId)
      .maybeSingle();

    if (fFetchError) console.error("Formation Fetch Error:", fFetchError);

    if (!formation) {
      console.log("Formation not found, creating:", formData.planId);
      const { data: newFormation, error: fError } = await supabaseAdmin
        .from('formations')
        .insert({
          title: formData.planId.replace(/_/g, ' ').replace(/-/g, ' ').toUpperCase(),
          slug: formData.planId,
          price: 150,
          type: 'distanciel'
        })
        .select()
        .single();

      if (fError) {
        console.error("Formation Creation Error:", fError);
        throw fError;
      }
      formation = newFormation;
    }

    // 3. Gestion de l'affectation (Auto pour Distanciel, Manuel pour Présentiel)
    const isPresentiel = formData.planId.toLowerCase().includes('standard') || formData.planId.toLowerCase().includes('presentiel');

    // Résolution de l'UUID de classe réel dans la base de données
    // On utilise external_id pour une correspondance exacte 1-to-1 avec le frontend
    let dbClassId: string | null = null;
    if (formData.classId) {
      if (formData.classId.includes('-')) {
        // Déjà un UUID Supabase → on l'utilise directement
        dbClassId = formData.classId;
      } else {
        // ID numérique de PRESENTIEL_CLASSES (ex: "1", "26")
        // On le mappe sur external_id en base de données
        const parsedId = parseInt(formData.classId);
        if (!isNaN(parsedId)) {
          const { data: matchedClass } = await supabaseAdmin
            .from('classes')
            .select('id')
            .eq('external_id', parsedId)
            .maybeSingle();

          if (matchedClass) {
            dbClassId = matchedClass.id;
            console.log(`✅ Resolved external_id ${parsedId} → DB UUID: ${dbClassId}`);
          } else {
            console.warn(`⚠️ No class found with external_id=${parsedId}. Student will be placed manually.`);
          }
        }
      }
    }

    if (isPresentiel) {
      console.log("Presentiel selected: Waiting for secretary assignment. Resolved Class ID:", dbClassId);

      const { data: existingIns, error: insFetchError } = await supabaseAdmin
        .from('inscriptions')
        .select('id')
        .eq('etudiant_id', studentId)
        .eq('formation_id', formation!.id)
        .maybeSingle();

      if (insFetchError) console.error("Inscription Fetch Error:", insFetchError);

      if (existingIns) {
        const { error: insError } = await supabaseAdmin
          .from('inscriptions')
          .update({
            status: 'en_attente_daffectation',
            class_id: dbClassId
          })
          .eq('id', existingIns.id);
        if (insError) throw insError;
      } else {
        const { error: insError } = await supabaseAdmin
          .from('inscriptions')
          .insert({
            etudiant_id: studentId,
            formation_id: formation!.id,
            class_id: dbClassId,
            status: 'en_attente_daffectation',
            academic_year: getCurrentAcademicYear(),
            // Prix figé à l'inscription : une baisse de tarif plus tard ne change pas ce qui est dû.
            expected_amount: Number(formation!.price) || null,
          });
        if (insError) throw insError;
      }
    } else {
      // 3. Distanciel: classe passée, sinon fallback sûr (jamais Session au hasard si niveaux officiels).
      let finalClassId = dbClassId;

      if (!finalClassId) {
        const { data: activeClasses, error: cFetchError } = await supabaseAdmin
          .from('classes')
          .select('id, name, external_id')
          .eq('formation_id', formation!.id)
          .eq('is_active', true);

        if (cFetchError) console.error("Class Fetch Error:", cFetchError);

        const { pickCheckoutFallbackClass } = await import('@/lib/checkout-class-fallback');
        const {
          isOfficialDistanceClassId,
          isLeveledDistanceFormationSlug,
        } = await import('@/lib/distance-data');
        const { isOfficialPresentielClass } = await import('@/lib/presentiel-data');
        const picked = pickCheckoutFallbackClass(
          (activeClasses || []).map((classe: any) => ({
            id: classe.id,
            name: classe.name,
            externalId: classe.external_id,
          })),
          (externalId) => isOfficialDistanceClassId(externalId) || isOfficialPresentielClass(externalId),
        );

        if (picked) {
          finalClassId = picked.id;
        } else if ((activeClasses || []).length === 0 && !isLeveledDistanceFormationSlug(formation!.slug)) {
          console.log("Class not found for formation, creating default class");
          const { data: newClass, error: cError } = await supabaseAdmin
            .from('classes')
            .insert({
              formation_id: formation!.id,
              name: `Session ${new Date().getFullYear()}`,
              type: 'distanciel',
              academic_year: getCurrentAcademicYear()
            })
            .select()
            .single();

          if (cError || !newClass) {
            console.error("Class Creation Error:", cError);
            throw cError || new Error("Failed to create default class");
          }
          finalClassId = newClass.id;
        }
      }

      // 4. Inscrit l'élève à la formation (pas seulement à une classe) pour éviter les doublons distanciel
      const { data: existingIns, error: insFetchError } = await supabaseAdmin
        .from('inscriptions')
        .select('id')
        .eq('etudiant_id', studentId)
        .eq('formation_id', formation!.id)
        .eq('academic_year', getCurrentAcademicYear())
        .maybeSingle();

      if (insFetchError) console.error("Inscription Fetch Error:", insFetchError);

      if (existingIns) {
        const { error: insError } = await supabaseAdmin
          .from('inscriptions')
          .update({
            status: 'en_attente',
            class_id: finalClassId,
          })
          .eq('id', existingIns.id);
        if (insError) throw insError;
      } else {
        const { error: insError } = await supabaseAdmin
          .from('inscriptions')
          .insert({
            etudiant_id: studentId,
            formation_id: formation!.id,
            class_id: finalClassId,
            status: 'en_attente',
            academic_year: getCurrentAcademicYear(),
            expected_amount: Number(formation!.price) || null,
          });
        if (insError) throw insError;
      }
    }

    console.log("Registration successful for:", formData.email);
    return { success: true };
  } catch (err: any) {
    console.error("Critical Action Error:", err.message || err);
    return { success: false, error: err.message || "Internal Server Error" };
  }
}

export async function fetchStudentsAction(academicYear?: string) {
  try {
    let query = supabaseAdmin
      .from('etudiants')
      .select(`
        *,
        inscriptions (
          id,
          status,
          paid_status,
          formation_id,
          class_id,
          academic_year,
          formations (id, title, type),
          classes (
            name,
            type,
            external_id,
            niveau,
            age_condition,
            day_of_week,
            periode,
            audience,
            formations (title, type)
          )
        )
      `)
      .order('created_at', { ascending: false });

    // If we want to filter students by academic year, we'd ideally filter on inscriptions
    // For now, we'll fetch all students and filter later or let the frontend do it if complex, 
    // but we can filter by querying inscriptions specifically if needed.
    // If we want to filter students by academic year, we filter on inscriptions
    let { data, error } = await query;

    if (error) throw error;

    if (data && academicYear) {
      data = data.filter((student: any) =>
        !student.inscriptions ||
        student.inscriptions.length === 0 ||
        student.inscriptions.some((ins: any) => ins.academic_year === academicYear)
      );
    }

    // MASQUER LES PANIERS ABANDONNÉS (Étudiants n'ayant pas payé)
    if (data) {
      data = data.filter((student: any) => {
        // Les étudiants créés manuellement par l'admin restent toujours visibles
        if (student.id && String(student.id).startsWith('manual_')) return true;
        // Si l'étudiant est actif, valide, etc., on le garde
        if (student.status !== 'en_attente') return true;
        // S'il est 'en_attente', on vérifie s'il a au moins UNE inscription payée
        const hasPaidInscription = student.inscriptions?.some((ins: any) =>
          ins.paid_status === 'paye'
        );
        return hasPaidInscription;
      });

      // MASQUER LES PARENTS (qui n'ont pas d'inscriptions de cours propres mais seulement des enfants inscrits)
      data = data.filter((student: any) => {
        const isParentWithoutInscriptions = (!student.inscriptions || student.inscriptions.length === 0) &&
          !(student.id && String(student.id).startsWith('manual_'));
        return !isParentWithoutInscriptions;
      });

      for (const student of data) {
        for (const ins of student.inscriptions || []) {
          if (ins.classes) {
            ins.classes.name = resolvePresentielClassName(ins.classes);
          }
        }
      }
    }

    return { success: true, data };
  } catch (err) {
    console.error("Fetch Action Error:", err);
    return { success: false, error: "Failed to fetch students" };
  }
}

export async function fetchStudentByIdAction(id: string) {
  try {
    const { data, error } = await supabaseAdmin
      .from('etudiants')
      .select(`
        *,
        inscriptions (
          status,
          academic_year,
          formations (title),
          classes (name, type, external_id, niveau, age_condition, day_of_week, periode, audience)
        )
      `)
      .eq('id', id)
      .single();

    if (error) throw error;
    if (data?.inscriptions) {
      for (const ins of data.inscriptions) {
        if (ins.classes) {
          ins.classes.name = resolvePresentielClassName(ins.classes);
        }
      }
    }
    return { success: true, data };
  } catch (err) {
    console.error("Fetch Student Detail Error:", err);
    return { success: false, error: "Failed to fetch student details" };
  }
}

// Met à jour le lien WhatsApp d'une classe (admin uniquement)
export async function updateClassWhatsappAction(classId: string, whatsappLink: string) {
  try {
    const { error } = await supabaseAdmin
      .from('classes')
      .update({ whatsapp_link: whatsappLink || null })
      .eq('id', classId);

    if (error) throw error;
    return { success: true };
  } catch (err: any) {
    console.error("Update Class WhatsApp Error:", err);
    return { success: false, error: err.message };
  }
}

export async function fetchClassesAction(academicYear?: string) {
  try {
    let query = supabaseAdmin
      .from('classes')
      .select(`
        *,
        formations (title, slug),
        inscriptions (
          status,
          etudiant_id,
          etudiants (first_name, last_name, email, phone, created_at, status)
        )
      `);

    query = query.eq('is_active', true);

    if (academicYear) {
      query = query.eq('academic_year', academicYear);
    }

    const { data: classes, error: cError } = await query;

    if (cError) throw cError;

    const formatted = (classes || [])
      .filter((c: any) => c.type !== 'presentiel' || isOfficialPresentielClass(c.external_id))
      .map((c: any) => {
      let scheduleStr = presentielHoursLabel(c.day_of_week || '', c.periode);
      return {
        id: c.id,
        externalId: c.external_id ?? null,
        name: c.type === 'presentiel'
          ? resolvePresentielClassName({
              external_id: c.external_id,
              name: c.name,
              type: c.type,
              niveau: c.niveau,
              age_condition: c.age_condition,
              day_of_week: c.day_of_week,
              periode: c.periode,
              audience: c.audience,
            })
          : c.name,
        type: c.type,
        schedule: scheduleStr,
        capacity_limit: getPresentielCapacityLimit(c.external_id) ?? c.capacity_limit ?? 20,
        formationTitle: c.formations?.title,
        formationSlug: c.formations?.slug || null,
        formationId: c.formation_id || null,
        whatsappLink: c.whatsapp_link || null,
        teacherName: c.teacher_name || null,
      students: c.inscriptions
        .filter((i: any) => i.status !== 'en_attente' && i.etudiants?.status !== 'en_attente')
        .map((i: any) => ({
          id: i.etudiant_id,
          name: `${i.etudiants?.first_name || ''} ${i.etudiants?.last_name || ''}`.trim(),
          email: i.etudiants?.email,
          phone: i.etudiants?.phone,
          avatar: (i.etudiants?.first_name?.[0] || '') + (i.etudiants?.last_name?.[0] || ''),
          dateJoined: new Date(i.etudiants?.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })
        }))
      };
    })
    .sort((a: any, b: any) => {
      if (a.type !== b.type) return a.type === 'presentiel' ? -1 : 1;
      if (a.type === 'presentiel') return (a.externalId || 0) - (b.externalId || 0);
      const aOfficial = isOfficialDistanceClassId(a.externalId);
      const bOfficial = isOfficialDistanceClassId(b.externalId);
      if (aOfficial && bOfficial) return (a.externalId || 0) - (b.externalId || 0);
      if (aOfficial !== bOfficial) return aOfficial ? -1 : 1;
      const aLabel = `${a.formationTitle || ''} ${a.name || ''}`;
      const bLabel = `${b.formationTitle || ''} ${b.name || ''}`;
      return aLabel.localeCompare(bLabel, 'fr');
    });

    return { success: true, data: formatted };
  } catch (err) {
    console.error("Fetch Classes Error:", err);
    return { success: false, error: "Failed to fetch classes" };
  }
}

export async function assignStudentToClassAction(
  studentId: string,
  classId: string,
  customExpectedAmount?: number,
  inscriptionId?: string,
) {
  try {
    // 1. On récupère la formation liée à cette classe
    const { data: classe, error: classError } = await supabaseAdmin
      .from('classes')
      .select('formation_id, name, type, whatsapp_link, formations (price, title, slug)')
      .eq('id', classId)
      .single();

    if (classError) throw classError;

    const formationRow = unwrapRelation((classe as any)?.formations) as {
      price?: number;
      title?: string;
      slug?: string;
    } | null;
    const formationPrice = Number(formationRow?.price);
    const isEnseignant = isFormationEnseignante({
      slug: formationRow?.slug,
      title: formationRow?.title || (classe as any)?.name,
      name: (classe as any)?.name,
    });
    if (isEnseignant && !(customExpectedAmount !== undefined && customExpectedAmount > 0)) {
      return {
        success: false,
        error: "Pour une formation enseignant, saisissez le montant dû (tarif sur devis).",
      };
    }

    const expectedAmount = customExpectedAmount !== undefined && customExpectedAmount > 0
      ? customExpectedAmount
      : (Number.isFinite(formationPrice) && formationPrice > 0 ? formationPrice : undefined);
    const academicYear = getCurrentAcademicYear();

    // 2. On cherche les inscriptions de l'élève pour cette année
    const { data: yearInscriptions, error: fetchError } = await supabaseAdmin
      .from('inscriptions')
      .select('id, expected_amount, formation_id, status, created_at, classes (type), formations (price)')
      .eq('etudiant_id', studentId)
      .eq('academic_year', academicYear)
      .order('created_at', { ascending: false });

    if (fetchError) throw fetchError;

    const { resolveScolariteAssignTarget } = await import('@/lib/scolarite-assign');
    const target = resolveScolariteAssignTarget({
      inscriptionId,
      yearInscriptions: (yearInscriptions || []).map((i: any) => ({
        id: i.id,
        formation_id: i.formation_id,
        status: i.status,
        classType: (unwrapRelation(i.classes) as { type?: string } | null)?.type || null,
      })),
      targetFormationId: classe.formation_id,
      targetClassType: (classe as any)?.type || null,
    });

    const existing = target.mode === "update"
      ? (yearInscriptions || []).find((i: any) => i.id === target.inscriptionId)
        || { id: target.inscriptionId, formation_id: null, expected_amount: null }
      : null;

    if (existing) {
      const isTransfer = existing.formation_id !== classe.formation_id;
      const updatePayload: Record<string, unknown> = {
        class_id: classId,
        formation_id: classe.formation_id,
        status: 'actif',
      };
      if (customExpectedAmount !== undefined && customExpectedAmount > 0) {
        updatePayload.expected_amount = customExpectedAmount;
      } else if (isTransfer && expectedAmount !== undefined) {
        // Changement de formation : nouveau tarif, en gardant la remise déjà accordée
        // (code promo, fratrie, offre) sur l'ancienne inscription.
        const { computeTransferExpectedAmount } = await import('@/lib/scolarite-assign');
        const oldCatalog = (unwrapRelation((existing as any).formations) as { price?: number } | null)?.price;
        updatePayload.expected_amount = computeTransferExpectedAmount({
          oldExpected: existing.expected_amount == null ? null : Number(existing.expected_amount),
          oldCatalogPrice: oldCatalog == null ? null : Number(oldCatalog),
          newCatalogPrice: expectedAmount,
        }) ?? expectedAmount;
      } else if (existing.expected_amount == null && expectedAmount !== undefined) {
        updatePayload.expected_amount = expectedAmount;
      }
      const { error } = await supabaseAdmin
        .from('inscriptions')
        .update(updatePayload)
        .eq('id', existing.id);

      if (error) throw error;

      // Présentiel sans inscription ciblée : ne pas laisser 2 créneaux facturés.
      // Si on modifie UNE formation existante, on ne touche pas aux autres.
      const leftovers = inscriptionId || (classe as any)?.type !== 'presentiel'
        ? []
        : (yearInscriptions || []).filter((i: any) => {
            if (i.id === existing.id) return false;
            if (!['valide', 'actif', 'en_attente', 'en_attente_daffectation'].includes(i.status)) return false;
            const t = (unwrapRelation(i.classes) as { type?: string } | null)?.type || null;
            return t === 'presentiel';
          });
      for (const old of leftovers) {
        await supabaseAdmin.from('paiements').update({ inscription_id: existing.id }).eq('inscription_id', old.id);
        const { error: delError } = await supabaseAdmin.from('inscriptions').delete().eq('id', old.id);
        if (delError) console.error('[AssignClass] Failed to remove duplicate inscription', old.id, delError);
      }
    } else {
      // Création d'une nouvelle inscription directe
      const { error } = await supabaseAdmin
        .from('inscriptions')
        .insert({
          etudiant_id: studentId,
          class_id: classId,
          formation_id: classe.formation_id,
          status: 'actif',
          academic_year: academicYear,
          ...(expectedAmount !== undefined ? { expected_amount: expectedAmount } : {}),
        });

      if (error) throw error;
    }

    // 3. On passe l'étudiant en statut 'actif' s'il ne l'était pas
    await supabaseAdmin
      .from('etudiants')
      .update({ status: 'actif' })
      .eq('id', studentId);

    // 4. Envoi de l'email d'affectation avec le lien WhatsApp (s'il existe)
    if (classe.whatsapp_link) {
      const { data: student } = await supabaseAdmin
        .from('etudiants')
        .select('email, first_name')
        .eq('id', studentId)
        .single();

      if (student?.email) {
        try {
          const { sendClassAssignmentEmail } = await import('@/lib/mail');
          await sendClassAssignmentEmail(
            student.email,
            student.first_name || 'Étudiant',
            classe.name,
            classe.whatsapp_link
          );
          console.log(`[AssignClass] WhatsApp email sent to ${student.email}`);
        } catch (mailErr) {
          console.error("[AssignClass] Failed to send class assignment email", mailErr);
        }
      }
    }

    return { success: true };
  } catch (err) {
    console.error("Assign Class Error:", err);
    return { success: false, error: "Impossible de modifier la formation. Réessayez ou contactez le support." };
  }
}

export async function sendMessageAction(receiverId: string, content: string) {
  try {
    const { auth } = await import("@clerk/nextjs/server");
    const { userId: adminId } = await auth();

    if (!adminId) throw new Error("Unauthorized");

    const { error } = await supabaseAdmin
      .from('messages')
      .insert({
        sender_id: adminId,
        receiver_id: receiverId,
        content: content
      });

    if (error) throw error;
    return { success: true };
  } catch (err: any) {
    console.error("Send Message Error:", err);
    return { success: false, error: err.message || "Failed to send message" };
  }
}

export async function createClassAction(data: { name: string, type: 'distanciel' | 'presentiel', formation_id: string }) {
  try {
    const { data: newClass, error } = await supabaseAdmin
      .from('classes')
      .insert({
        name: data.name,
        type: data.type,
        formation_id: data.formation_id,
        is_active: true,
        academic_year: getCurrentAcademicYear()
      })
      .select()
      .single();

    if (error) throw error;
    return { success: true, data: newClass };
  } catch (err) {
    console.error("Create Class Error:", err);
    return { success: false, error: "Failed to create class" };
  }
}

export async function fetchStudentsWaitingAssignmentAction() {
  try {
    // On récupère les étudiants qui n'ont pas encore d'inscription ACTIVE dans une classe
    // ou qui ont un statut d'inscription 'en_attente_daffectation'
    const { data, error } = await supabaseAdmin
      .from('etudiants')
      .select(`
        id,
        first_name,
        last_name,
        email,
        inscriptions (
          id,
          status,
          class_id
        )
      `);

    if (error) throw error;

    // Filtrer côté serveur pour simplifier : 
    // On garde ceux qui n'ont AUCUNE inscription OU au moins une inscription sans class_id
    let filtered = data.filter((s: any) => {
      if (!s.inscriptions || s.inscriptions.length === 0) return true;
      return s.inscriptions.some((i: any) => !i.class_id || i.status === 'en_attente_daffectation');
    });

    // MASQUER LES PANIERS ABANDONNÉS
    filtered = filtered.filter((student: any) => {
      if (student.id && String(student.id).startsWith('manual_')) return true;
      if (student.status !== 'en_attente') return true;
      const hasPaidInscription = student.inscriptions?.some((ins: any) =>
        ins.paid_status === 'paye'
      );
      return hasPaidInscription;
    });

    return { success: true, data: filtered };
  } catch (err) {
    console.error("Fetch Waiting Students Error:", err);
    return { success: false, error: "Failed to fetch waiting students" };
  }
}

export async function fetchFormationsAction() {
  try {
    const { data, error } = await supabaseAdmin
      .from('formations')
      .select('*')
      .order('title');

    if (error) throw error;
    return { success: true, data };
  } catch (err) {
    console.error("Fetch Formations Error:", err);
    return { success: false, error: "Failed to fetch formations" };
  }
}

export async function createStudentManualAction(data: {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  address?: string;
  payment_status?: string;
  payment_method?: string;
  amount_paid?: string;
}) {
  try {
    const status = data.payment_status === 'a_jour' ? 'actif' : 'en_attente';
    const firstName = String(data.first_name || '').trim();
    const lastName = String(data.last_name || '').trim();
    const email = String(data.email || '').trim().toLowerCase();
    const baseEmail = (() => {
      if (!email.includes('@')) return email;
      const [local, domain] = email.split('@');
      return `${local.split('+')[0]}@${domain}`;
    })();

    // Évite les doubles saisies : même email + même prénom/nom
    const { data: existingMatches } = await supabaseAdmin
      .from('etudiants')
      .select('id, first_name, last_name, email, phone, status')
      .eq('email', baseEmail)
      .limit(50);

    const existing = (existingMatches || []).find((s: any) =>
      String(s.first_name || '').trim().toLowerCase() === firstName.toLowerCase() &&
      String(s.last_name || '').trim().toLowerCase() === lastName.toLowerCase()
    );

    let newStudent = existing || null;

    if (existing) {
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('etudiants')
        .update({
          phone: data.phone || existing.phone,
          status: data.payment_status === 'a_jour' ? 'actif' : existing.status,
        })
        .eq('id', existing.id)
        .select()
        .single();
      if (updateError) throw updateError;
      newStudent = updated;
    } else {
      const studentId = `manual_${Date.now()}`;
      const { data: created, error } = await supabaseAdmin
        .from('etudiants')
        .insert({
          id: studentId,
          first_name: firstName,
          last_name: lastName,
          email: baseEmail,
          phone: data.phone,
          status: status
        })
        .select()
        .single();
      if (error) throw error;
      newStudent = created;
    }

    // Si paiement manuel effectué, on l'enregistre dans 'paiements'
    if (data.payment_status === 'a_jour' && newStudent?.id) {
      const amount = parseFloat(data.amount_paid || '0') || 0;
      if (amount <= 0) {
        return { success: false, error: "Indiquez le montant réellement payé (ex. 649 pour le Tajwid intensif)." };
      }
      const methodLabel = data.payment_method === 'liquide' ? 'Liquide' : 'Virement';
      await supabaseAdmin.from('paiements').insert({
        etudiant_id: newStudent.id,
        stripe_session_id: `manual_${data.payment_method || 'virement'}_${Date.now()}`,
        amount: amount,
        currency: 'EUR',
        status: 'succeeded',
        error_message: `Paiement Manuel (${methodLabel})`
      });
    }

    // Exécution en parallèle de l'email et de l'invitation Clerk pour gagner du temps
    const emailPromise = sendWelcomeEmail(baseEmail || data.email, firstName || 'Élève')
      .catch(mailErr => console.error("Failed to send welcome email:", mailErr));

    const clerkPromise = clerkClient().then(client => {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://ishes.fr";
      return client.invitations.createInvitation({
        emailAddress: baseEmail || data.email,
        publicMetadata: { role: 'etudiant' },
        ignoreExisting: true,
        notify: true,
        redirectUrl: clerkInviteRedirectUrl(appUrl)
      });
    }).then(() => console.log(`Clerk invitation sent to ${baseEmail || data.email}`))
      .catch(clerkErr => console.error("Failed to create Clerk invitation:", clerkErr));

    // On attend les deux tâches en même temps plutôt que l'une après l'autre
    await Promise.all([emailPromise, clerkPromise]);

    return { success: true, data: newStudent, reused: Boolean(existing) };
  } catch (err) {
    console.error("Manual Student Creation Error:", err);
    return { success: false, error: "Failed to create student profile" };
  }
}

async function sendClerkAccountInvite(email: string, firstName?: string | null) {
  const emailAddress = normalizeInviteEmail(email);
  if (!isInvitableEmail(emailAddress)) {
    return { ok: false as const, already: false, error: "Cet élève n'a pas d'e-mail valide pour l'invitation Clerk." };
  }

  const app = resolveProductionAppUrl(process.env.NEXT_PUBLIC_APP_URL);
  const appUrl = app.ok ? app.url : "https://ishes.fr";

  try {
    const client = await clerkClient();
    await client.invitations.createInvitation({
      emailAddress,
      publicMetadata: {
        role: 'etudiant',
        recipient_name: String(firstName || '').trim(),
      },
      ignoreExisting: true,
      notify: true,
      redirectUrl: clerkInviteRedirectUrl(appUrl),
    });
    return { ok: true as const, already: false };
  } catch (inviteErr: any) {
    const code = String(inviteErr?.errors?.[0]?.code || '');
    const message = String(inviteErr?.errors?.[0]?.message || inviteErr?.message || '');
    const parsed = clerkInviteErrorMessage(code, message);
    if (parsed.kind === "already") {
      return { ok: true as const, already: true };
    }
    console.error('[RELANCE_CLERK_INVITE_ERROR]', inviteErr);
    return { ok: false as const, already: false, error: parsed.error };
  }
}

export async function sendPaymentReminderAction(studentId: string) {
  try {
    const { data: student, error } = await supabaseAdmin
      .from('etudiants')
      .select('email, first_name')
      .eq('id', studentId)
      .single();

    if (error || !student) throw new Error("Student not found");

    const clerk = await sendClerkAccountInvite(student.email, student.first_name);
    if (!clerk.ok) {
      return { success: false, error: clerk.error };
    }
    return {
      success: true,
      warning: clerk.already
        ? `Ce parent a déjà un compte Clerk sur ${student.email}. Il se connecte avec cet e-mail pour voir ses enfants.`
        : `Invitation Clerk de création de compte envoyée à ${student.email}. Aucun e-mail SMTP : c'est le mail officiel Clerk.`,
    };
  } catch (err: any) {
    console.error("Payment Reminder Error:", err);
    return { success: false, error: err.message || "Failed to send payment reminder" };
  }
}

export async function updateStudentAction(id: string, data: any) {
  try {
    const { data: currentStudent } = await supabaseAdmin
      .from('etudiants')
      .select('email, clerk_user_id')
      .eq('id', id)
      .single();

    let targetEmail = data.email;
    // Protection anti-doublon : on conserve l'email d'origine si la base est identique
    // SAUF pour les élèves saisis manuellement (sans clerk_user_id) où l'admin doit pouvoir corriger l'email
    const isManualStudent = !currentStudent?.clerk_user_id;
    if (!isManualStudent && currentStudent && data.email) {
      const getBaseEmail = (e: string) => {
        if (!e) return "";
        const parts = e.split('@');
        if (parts.length !== 2) return e;
        return parts[0].split('+')[0].toLowerCase();
      };

      const currentBase = getBaseEmail(currentStudent.email);
      const newBase = getBaseEmail(data.email);

      if (currentBase === newBase) {
        targetEmail = currentStudent.email;
      }
    }

    const { error } = await supabaseAdmin
      .from('etudiants')
      .update({
        first_name: data.first_name,
        last_name: data.last_name,
        email: targetEmail,
        phone: data.phone
      })
      .eq('id', id);

    if (error) throw error;

    // Check if billing status was just changed to paid
    if (data.payment_status === 'a_jour' && data._original_payment_status === 'en_attente') {
      const methodStr = data.payment_method || 'manual';
      const { error: pError } = await supabaseAdmin
        .from('paiements')
        .insert({
          etudiant_id: id,
          amount: parseFloat(data.amount_paid) || 150,
          status: 'succeeded',
          currency: 'EUR',
          stripe_session_id: `manual_${methodStr}_${Date.now()}`
        });

      if (pError) console.error("Failed to add manual payment on update:", pError);

      // Débloquer l'étudiant (et toute la famille)
      const emailToUse = targetEmail || currentStudent?.email;
      if (emailToUse && typeof emailToUse === 'string') {
        const baseEmail = emailToUse.split('@').length === 2
          ? `${emailToUse.split('@')[0].split('+')[0]}@${emailToUse.split('@')[1]}`.toLowerCase()
          : emailToUse.toLowerCase();

        const { data: familyMembers } = await supabaseAdmin
          .from('etudiants')
          .select('id')
          .eq('email', baseEmail);

        if (familyMembers && familyMembers.length > 0) {
          const familyIds = familyMembers.map(m => m.id);
          await supabaseAdmin
            .from('inscriptions')
            .update({ paid_status: 'paye' })
            .in('etudiant_id', familyIds)
            .eq('status', 'valide');
          console.log(`[ADMIN_MANUAL_UNLOCK] Restored paid_status to 'paye' for family:`, familyIds);
        }
      }
    }

    return { success: true };
  } catch (err) {
    console.error("Update Student Error:", err);
    return { success: false, error: 'Failed to find duplicate student in webhook' };
  }
}

// --- NOUVEAU: Récupération des capacités pour le site vitrine ---
export async function getClassesCapacitiesAction() {
  try {
    const { data, error } = await supabaseAdmin
      .from('classes')
      .select(`
        external_id,
        capacity_limit,
        inscriptions (id)
      `)
      .not('external_id', 'is', null);

    if (error) throw error;

    const capacities: Record<string, { capacity: number; enrolled: number }> = {};
    if (data) {
      data.forEach((c: any) => {
        if (c.external_id) {
          // Filtrer les inscriptions actives si besoin, mais en général on compte toutes les inscriptions
          capacities[c.external_id.toString()] = {
            capacity: getPresentielCapacityLimit(c.external_id) ?? c.capacity_limit ?? 20,
            enrolled: c.inscriptions ? c.inscriptions.length : 0
          };
        }
      });
    }

    return { success: true, data: capacities };
  } catch (err) {
    console.error("Fetch capacities error:", err);
    return { success: false, error: "Failed to fetch capacities" };
  }
}

export async function deleteStudentAction(id: string) {
  try {
    // 1. Fetch student
    const { data: studentToDelete } = await supabaseAdmin
      .from('etudiants')
      .select('email')
      .eq('id', id)
      .maybeSingle();

    if (!studentToDelete) return { success: true };

    // On supprime AUSSI par email pour nettoyer les comptes orphelins (invitations ou comptes non liés) si c'est le DERNIER élève avec cet email
    if (studentToDelete.email) {
      const { count } = await supabaseAdmin
        .from('etudiants')
        .select('*', { count: 'exact', head: true })
        .eq('email', studentToDelete.email);

      if (count && count <= 1) {
        try {
          const { clerkClient } = await import("@clerk/nextjs/server");
          const client = await clerkClient();
          const usersList = await client.users.getUserList({
            emailAddress: [studentToDelete.email]
          });
          if (usersList && usersList.data && usersList.data.length > 0) {
            for (const u of usersList.data) {
              await client.users.deleteUser(u.id);
              console.log(`Clerk user ${u.id} (${studentToDelete.email}) deleted successfully.`);
            }
          }
        } catch (clerkErr) {
          console.error(`Failed to delete Clerk user by email ${studentToDelete.email}:`, clerkErr);
        }
      }
    }

    // Delete records linked to this specific student row
    await supabaseAdmin.from('inscriptions').delete().eq('etudiant_id', id);
    await supabaseAdmin.from('paiements').delete().eq('etudiant_id', id);
    await supabaseAdmin.from('push_subscriptions').delete().eq('etudiant_id', id);
    await supabaseAdmin.from('messages').delete().eq('sender_id', id);
    await supabaseAdmin.from('messages').delete().eq('receiver_id', id);

    const { error } = await supabaseAdmin
      .from('etudiants')
      .delete()
      .eq('id', id);

    if (error) throw error;
    return { success: true };
  } catch (err: any) {
    console.error("Delete Student Error:", err);
    return { success: false, error: err.message || "Failed to delete student" };
  }
}

export async function fetchPaymentsAction() {
  try {
    const { data, error } = await supabaseAdmin
      .from('paiements')
      .select(`
        *,
        etudiants (
          id,
          first_name,
          last_name,
          email,
          phone
        ),
        inscriptions (
          id,
          status,
          paid_status,
          formations (
            title,
            type
          ),
          classes (
            name,
            type
          )
        )
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const getBaseEmail = (e: string) => {
      if (!e) return '';
      const [local, domain] = e.toLowerCase().split('@');
      if (!domain) return e.toLowerCase();
      return `${local.split('+')[0]}@${domain}`;
    };

    // Enrichissement familial
    // Pour chaque paiement, on récupère tous les autres membres de la famille (même email de base)
    const enriched = await Promise.all((data || []).map(async (p: any) => {
      const payer = Array.isArray(p.etudiants) ? p.etudiants[0] : p.etudiants;
      if (!payer) return { ...p, familyMembers: [] };

      const baseEmail = getBaseEmail(payer.email);

      // Chercher tous les étudiants ayant le même email de base
      let family: any[] = [];
      if (baseEmail) {
        const { data } = await supabaseAdmin
          .from('etudiants')
          .select(`
            id, first_name, last_name, email,
            inscriptions (
              id, status, paid_status,
            formations ( title, type ),
            classes ( name, type )
          )
        `)
        .eq('email', baseEmail);
        family = data || [];
      }

      const familyMembers = (family || []).map((c: any) => ({
        id: c.id,
        firstName: c.first_name,
        lastName: c.last_name,
        email: c.email,
        inscription: Array.isArray(c.inscriptions) ? c.inscriptions[0] : c.inscriptions,
      }));

      return { ...p, familyMembers };
    }));

    return { success: true, data: enriched };
  } catch (err) {
    console.error("Fetch Payments Error:", err);
    return { success: false, error: "Failed to fetch payments" };
  }
}

export async function fetchStudentTimetableAction(clerkUserId: string, email?: string) {
  try {
    let query = supabaseAdmin.from('etudiants').select('id');
    if (clerkUserId) {
      query = query.eq('clerk_user_id', clerkUserId);
    } else if (email) {
      query = query.ilike('email', email);
    }
    const { data: etudiant, error: eError } = await query.maybeSingle();
    if (eError || !etudiant) {
      console.log("Student not found for timetable query:", clerkUserId, email);
      return { success: true, data: [] };
    }

    const { data: inscriptions, error: iError } = await supabaseAdmin
      .from('inscriptions')
      .select(`
        status,
        classes (
          id,
          name,
          type,
          day_of_week,
          periode,
          niveau,
          age_condition,
          capacity_limit,
          whatsapp_link,
          external_id
        ),
        formations (
          title
        )
      `)
      .eq('etudiant_id', etudiant.id)
      .eq('status', 'valide');

    if (iError) throw iError;

    // Formater pour l'emploi du temps
    const formattedEvents = inscriptions
      .filter((ins: any) => ins.classes)
      .map((ins: any) => {
        const c = ins.classes;
        const dayMap: Record<string, string> = {
          lundi: "Lun",
          mardi: "Mar",
          mercredi: "Mer",
          jeudi: "Jeu",
          vendredi: "Ven",
          samedi: "Sam",
          dimanche: "Dim"
        };
        const dayOfWeek = c.day_of_week?.toLowerCase() || "";
        const mappedDay = dayMap[dayOfWeek] || "Lun";
        const timeSlot = presentielHoursLabel(dayOfWeek, c.periode).replace(/h/g, ':') || "18:30 - 20:00";

        return {
          day: mappedDay,
          time: timeSlot,
          title: ins.formations?.title || resolvePresentielClassName(c),
          className: resolvePresentielClassName(c),
          niveau: c.niveau,
          ageCondition: c.age_condition,
          dayOfWeek: c.day_of_week,
          periode: c.periode,
          whatsappLink: c.whatsapp_link || null,
          type: c.type === "presentiel" ? "Présentiel (Salle ISHES)" : "Distanciel (Zoom)",
          color: c.type === "presentiel" ? "bg-[#086b51]/10 border-[#086b51]/20 text-[#086b51]" : "bg-blue-50 border-blue-100 text-blue-700"
        };
      });

    return { success: true, data: formattedEvents };
  } catch (err) {
    console.error("Fetch Student Timetable Error:", err);
    return { success: false, error: "Failed to fetch student timetable" };
  }
}

// Récupère les infos de classe pour la carte "Ma Classe" dans le dashboard élève
export async function fetchStudentClassInfoAction(clerkUserId: string, email?: string) {
  try {
    let query = supabaseAdmin.from('etudiants').select('id, first_name');
    if (clerkUserId) query = query.eq('clerk_user_id', clerkUserId);
    else if (email) query = query.ilike('email', email);
    const { data: etudiant } = await query.maybeSingle();
    if (!etudiant) return { success: true, data: null };

    const { data: inscription } = await supabaseAdmin
      .from('inscriptions')
      .select(`
        status,
        classes (
          id, name, type, day_of_week, periode,
          niveau, age_condition, whatsapp_link, external_id
        ),
        formations (title)
      `)
      .eq('etudiant_id', etudiant.id)
      .in('status', ['valide', 'actif', 'en_attente_daffectation'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!inscription) return { success: true, data: null };

    const c = inscription.classes as any;
    const dayOfWeek = c?.day_of_week?.toLowerCase() || "";
    const timeSlot = presentielHoursLabel(dayOfWeek, c?.periode).replace(/h/g, ':') || "18:30 - 20:00";

    return {
      success: true,
      data: {
        status: inscription.status,
        formationTitle: (inscription.formations as any)?.title || null,
        className: c ? resolvePresentielClassName(c) : null,
        niveau: c?.niveau || null,
        ageCondition: c?.age_condition || null,
        dayOfWeek: c?.day_of_week || null,
        periode: c?.periode || null,
        timeSlot,
        whatsappLink: c?.whatsapp_link || null,
        isPresentiel: c?.type === "presentiel",
      }
    };
  } catch (err) {
    console.error("Fetch Student Class Info Error:", err);
    return { success: false, error: "Failed to fetch class info" };
  }
}

/**
 * Synchronise l'état d'un utilisateur Clerk lors de son login.
 * Nouvelle architecture simple :
 * - Cherche tous les étudiants avec le même email de base
 * - Met à jour leur clerk_user_id
 * - Crée un profil Supabase minimal si nécessaire (espace vide)
 */
export async function syncStudentStateOnLogin(profile: {
  clerkUserId: string;
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}) {
  try {
    const { userId } = await auth();
    if (!userId || userId !== profile.clerkUserId) {
      return { success: false, error: "Non autorisé" };
    }

    const { clerkUserId, email, firstName, lastName, phone } = profile;
    const baseEmail = email.toLowerCase().split('@').length === 2
      ? `${email.toLowerCase().split('@')[0].split('+')[0]}@${email.toLowerCase().split('@')[1]}`
      : email.toLowerCase();

    // Chercher tous les étudiants ayant cet email de base
    const { data: familyStudents } = await supabaseAdmin
      .from('etudiants')
      .select('id, clerk_user_id')
      .eq('email', baseEmail);

    if (familyStudents && familyStudents.length > 0) {
      // Mettre à jour clerk_user_id pour tous les élèves de cette famille
      for (const student of familyStudents) {
        if (student.clerk_user_id !== clerkUserId) {
          await supabaseAdmin
            .from('etudiants')
            .update({ clerk_user_id: clerkUserId })
            .eq('id', student.id);
        }
        // Recalcule paye/partiel/impaye pour débloquer l'espace élève après acompte Stripe
        await syncStudentPaidStatus(student.id);
      }
      console.log(`[SYNC_LOGIN] ${familyStudents.length} student(s) linked to ${clerkUserId} for ${baseEmail}`);
    } else {
      // Aucun élève trouvé pour cet email :
      // Cas admin ou parent dont les enfants ont été désinscrit.
      const isAdmin = isAdminEmail(email);

      // Vérifier s'il existe déjà un profil avec ce Clerk ID (cas reconnexion)
      const { data: existingByClerkId } = await supabaseAdmin
        .from('etudiants')
        .select('id')
        .eq('clerk_user_id', clerkUserId)
        .maybeSingle();

      if (!existingByClerkId) {
        if (!isAdmin) {
          console.warn(`[SYNC_LOGIN] Attempted unauthorized login for non-admin: ${email}`);
          return { success: false, error: "Non autorisé (aucun élève associé à cet email)" };
        }

        const { error: insertError } = await supabaseAdmin
          .from('etudiants')
          .insert({
            id: crypto.randomUUID(),
            email: baseEmail,
            first_name: firstName || '',
            last_name: lastName || '',
            phone: phone || '',
            role: 'admin',
            status: 'actif',
            clerk_user_id: clerkUserId,
          });

        if (insertError) {
          console.warn('[SYNC_LOGIN] Profile creation error:', insertError.message);
        } else {
          console.log(`[SYNC_LOGIN] Created minimal profile for ${baseEmail} (${clerkUserId})`);
        }
      }
    }

    return { success: true };
  } catch (err: any) {
    console.error('[SYNC_LOGIN] Error:', err);
    return { success: false, error: err.message };
  }
}



export async function fetchPaymentsByStudentAction(studentId: string) {
  try {
    // Récupérer l'étudiant pour obtenir son email
    const { data: etudiant } = await supabaseAdmin
      .from('etudiants')
      .select('id, email, first_name, last_name')
      .eq('id', studentId)
      .maybeSingle();

    if (!etudiant) return { success: true, data: [] };

    const getBaseEmail = (e: string) => {
      if (!e) return '';
      const [local, domain] = e.toLowerCase().split('@');
      if (!domain) return e.toLowerCase();
      return `${local.split('+')[0]}@${domain}`;
    };

    const baseEmail = getBaseEmail(etudiant.email);

    // Récupérer tous les membres de la famille (même email de base)
    let familyStudents: any[] = [];
    if (baseEmail) {
      const { data } = await supabaseAdmin
        .from('etudiants')
        .select('id, first_name, last_name, email, inscriptions(id, status, paid_status, formations(title), classes(name))')
        .eq('email', baseEmail);
      familyStudents = data || [];
    } else {
      familyStudents = [etudiant];
    }

    const allMembers = (familyStudents || []).map((s: any) => ({
      id: s.id,
      firstName: s.first_name || '',
      lastName: s.last_name || '',
      inscriptions: Array.isArray(s.inscriptions) ? s.inscriptions : (s.inscriptions ? [s.inscriptions] : []),
    }));

    const familyIds = allMembers.map(m => m.id);

    // Récupérer les paiements de toute la famille
    const { data: payments, error } = await supabaseAdmin
      .from('paiements')
      .select(`
        *,
        inscriptions (
          formations (title),
          classes (name)
        )
      `)
      .in('etudiant_id', familyIds)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const getBillingStudent = (etudiantId: string) => {
      const member = allMembers.find((m) => m.id === etudiantId);
      const student = (familyStudents || []).find((f: any) => f.id === etudiantId);
      return {
        firstName: member?.firstName || student?.first_name,
        lastName: member?.lastName || student?.last_name,
        email: student?.email || etudiant.email,
      };
    };

    // Même règle que la facturation admin : 1er checkout cs_ + mensualités
    const deduplicated = pickBillingPayments(payments || [], getBillingStudent);

    // Enrichir avec le contexte familial
    const enriched = deduplicated.map((p: any) => {
      const paymentFormationTitle = p.inscriptions?.formations?.title;
      const paymentFamilyMembers = allMembers
        .map(m => {
          const matchingIns = m.inscriptions.find((i: any) => i.formations?.title === paymentFormationTitle) || m.inscriptions[0];
          return { id: m.id, firstName: m.firstName, lastName: m.lastName, inscription: matchingIns || null };
        })
        .filter(member => member.inscription !== null);

      const activeFamilyCount = paymentFamilyMembers.length;
      return {
        ...p,
        isFamilyPayment: activeFamilyCount > 1,
        familyMembersCount: activeFamilyCount,
        familyMembers: activeFamilyCount > 1 ? paymentFamilyMembers : [],
      };
    });

    return { success: true, data: enriched };
  } catch (err) {
    console.error('Fetch Student Payments Error:', err);
    return { success: false, error: 'Failed to fetch student payments' };
  }
}


export async function fetchStudentCertificateDataAction(profile: {
  clerkUserId: string;
  email: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
}) {
  try {
    const { clerkUserId, email } = profile;
    const baseEmail = email.toLowerCase().split('@').length === 2
      ? `${email.toLowerCase().split('@')[0].split('+')[0]}@${email.toLowerCase().split('@')[1]}`
      : email.toLowerCase();

    // Sync (créer le profil si absent, lier le clerk_user_id)
    await syncStudentStateOnLogin(profile);

    // Récupérer tous les élèves de cette famille (même email)
    const { data: familyMembers } = await supabaseAdmin
      .from('etudiants')
      .select('*')
      .eq('email', baseEmail);

    if (!familyMembers || familyMembers.length === 0) {
      return { success: true, data: [], isParentOnly: true };
    }

    const familyIds = familyMembers.map((m: any) => m.id);

    // Récupérer les inscriptions actives et payées
    const { data: inscriptions } = await supabaseAdmin
      .from('inscriptions')
      .select(`
        id,
        etudiant_id,
        status,
        paid_status,
        created_at,
        formations (title, type),
        classes (id, name, type, whatsapp_link, external_id)
      `)
      .in('etudiant_id', familyIds)
      .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation'])
      .order('created_at', { ascending: false });

    // Mapper chaque élève à son inscription la plus récente
    const childrenData = familyMembers
      .map((member: any) => {
        const isManual = member.id && String(member.id).startsWith('manual_');
        const memberInscriptions = (inscriptions || []).filter((i: any) =>
          i.etudiant_id === member.id &&
          inscriptionGrantsStudentAccess(i.paid_status, { isManualStudent: isManual })
        );
        const latestInscription = memberInscriptions[0];
        if (!latestInscription) return null;

        const classRow = latestInscription.classes as any;
        const className = latestInscription.status === 'en_attente_daffectation'
          ? "En attente d'affectation"
          : latestInscription.status === 'en_attente'
            ? 'En attente de validation'
            : (classRow?.name || 'Session Standard');
        const classRefs = memberInscriptions.flatMap((inscription: any) => {
          const row = inscription.classes as { external_id?: number | string | null; id?: string | null } | null;
          return [row?.external_id, row?.id];
        });
        const classLabels = memberInscriptions.flatMap((inscription: any) => {
          const row = inscription.classes as { name?: string | null } | null;
          const formation = inscription.formations as { title?: string | null } | null;
          return [row?.name, formation?.title, className];
        });
        const rentreeSignals = memberInscriptions.map((inscription: any) => {
          const row = inscription.classes as { name?: string | null; type?: string | null } | null;
          const formation = inscription.formations as { title?: string | null; type?: string | null } | null;
          return {
            classType: row?.type,
            formationType: formation?.type,
            className: row?.name,
            formationTitle: formation?.title,
          };
        });

        return {
          id: member.id,
          firstName: member.first_name || '',
          lastName: member.last_name || '',
          email: member.email,
          dateJoined: member.created_at,
          inscriptionId: latestInscription.id,
          inscriptionDate: latestInscription.created_at,
          formationTitle: (latestInscription.formations as any)?.title || 'FORMATION ISHES',
          className,
          classType: classRow?.type || 'distanciel',
          whatsappLink: classRow?.whatsapp_link || null,
          status: latestInscription.status,
          fournituresDocs: getFournituresPublicDocs(classRefs, classLabels),
          rentreeDocs: getDistancielRentreePublicDocs(rentreeSignals),
          activeFormations: memberInscriptions.map((ins: any) => ({
            id: ins.id,
            formationTitle: (ins.formations as any)?.title || 'FORMATION ISHES',
            className: ins.status === 'en_attente_daffectation'
              ? "En attente d'affectation"
              : ins.status === 'en_attente'
                ? 'En attente de validation'
                : ((ins.classes as any)?.name || 'Session Standard'),
            classType: (ins.classes as any)?.type || 'distanciel',
            status: ins.status,
            whatsappLink: (ins.classes as any)?.whatsapp_link || null,
          })),
        };
      })
      .filter(Boolean);

    // Un compte peut exister sans inscription active (parent dont les enfants sont désinscrit)
    return { success: true, data: childrenData, isParentOnly: childrenData.length === 0 };
  } catch (err: any) {
    console.error('fetchStudentCertificateDataAction error:', err);
    return { success: false, error: 'Erreur lors du chargement du profil' };
  }
}

export async function exportAllStudentsDataAction() {
  try {
    const { data: etudiants, error } = await supabaseAdmin
      .from('etudiants')
      .select(`
        id, first_name, last_name, email, phone, created_at, status, role,
        inscriptions (
          id, status, paid_status,
          formations (title, type),
          classes (name, type)
        ),
        paiements (
          id, amount, status, created_at, stripe_session_id
        )
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return { success: true, data: etudiants };
  } catch (err) {
    console.error('Export error:', err);
    return { success: false, error: 'Failed to export data' };
  }
}

/**
 * Relance de paiement envoyée À LA MAIN par un administrateur (page Facturation).
 * Le site n'envoie plus aucune relance automatique : Stripe s'en charge seul.
 */
export async function sendPaymentReminderWithLinkAction(paymentId: string) {
  try {
    const adminUser = await currentUser();
    const adminEmail = adminUser?.primaryEmailAddress?.emailAddress || adminUser?.emailAddresses?.[0]?.emailAddress || '';
    if (!adminEmail || !isAdminEmail(adminEmail)) {
      return { success: false, error: 'Accès réservé aux administrateurs.' };
    }

    const { data: paiement } = await supabaseAdmin.from('paiements').select('*, etudiants(*)').eq('id', paymentId).single();
    if (!paiement) return { success: false, error: "Paiement introuvable" };

    const student = Array.isArray(paiement.etudiants) ? paiement.etudiants[0] : paiement.etudiants;
    if (!student || !student.email) return { success: false, error: "Étudiant ou email introuvable" };

    if (paiement.stripe_session_id?.startsWith('manual_') || student.id.startsWith('manual_')) {
      return { success: false, error: "Relance automatique non autorisée : il s'agit d'une saisie manuelle (pas de Stripe)." };
    }

    // Prélèvement d'un abonnement (facture Stripe `in_…`) : le lien envoyé est la
    // page de paiement de CETTE facture chez Stripe, jamais un paiement séparé.
    // Payer par ce lien solde la facture, donc Stripe ne la retente plus :
    // le parent ne peut pas être débité deux fois.
    if (String(paiement.stripe_session_id || '').startsWith('in_')) {
      const { retrieveInvoiceOrNull, configuredStripeAccounts, removeVoidedInvoicePayment } = await import('@/lib/stripe-invoice-sync');
      const accounts = configuredStripeAccounts();
      const preferred = normalizeStoredStripeAccount(paiement.stripe_account);
      let invoice: Awaited<ReturnType<typeof retrieveInvoiceOrNull>> = null;
      for (const account of [preferred, ...accounts.filter((a) => a !== preferred)].filter((a) => accounts.includes(a))) {
        invoice = await retrieveInvoiceOrNull(paiement.stripe_session_id, account);
        if (invoice) break;
      }
      if (!invoice) return { success: false, error: "Facture introuvable chez Stripe : aucune relance envoyée." };

      if (invoice.status === 'paid') {
        const update: Record<string, unknown> = { status: 'succeeded', error_message: null };
        if (invoice.amount_paid > 0) update.amount = invoice.amount_paid / 100;
        await supabaseAdmin.from('paiements').update(update).eq('id', paiement.id);
        await syncStudentPaidStatus(student.id);
        return { success: false, refreshed: true, error: "Ce prélèvement a déjà été encaissé par Stripe : le dossier vient d'être mis à jour, aucune relance envoyée." };
      }
      if (invoice.status === 'void') {
        await removeVoidedInvoicePayment(paiement.stripe_session_id);
        await syncStudentPaidStatus(student.id);
        return { success: false, refreshed: true, error: "Cette facture a été annulée chez Stripe : elle n'est plus due, aucune relance envoyée." };
      }
      const hostedUrl = invoice.hosted_invoice_url;
      if (!hostedUrl) return { success: false, error: "Stripe ne fournit pas de page de paiement pour cette facture : aucune relance envoyée." };

      const { sendPaymentReminderEmail } = await import('@/lib/mail');
      const sent = await sendPaymentReminderEmail(student.email, student.first_name || 'Élève', hostedUrl);
      if (!sent.success) return { success: false, error: String(sent.error) };
      return { success: true };
    }

    const amountInCents = Math.round(parseFloat(paiement.amount) * 100);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://ishes.fr";

    // Relance sur le même compte Stripe que le paiement d'origine
    let stripeAccount = normalizeStoredStripeAccount(paiement.stripe_account);
    if (!paiement.stripe_account) {
      const { data: ins } = await supabaseAdmin
        .from('inscriptions')
        .select('formations(type), formation_id')
        .eq('etudiant_id', student.id)
        .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const formation = Array.isArray(ins?.formations) ? ins?.formations[0] : ins?.formations;
      stripeAccount = resolveStripeAccount({
        formationType: (formation as any)?.type || null,
      });
    }

    const stripe = getStripeClient(stripeAccount, { legacyApi: true });

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: paiement.currency || 'eur',
            product_data: {
              name: 'Régularisation de paiement - ISHES',
            },
            unit_amount: amountInCents,
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      invoice_creation: { enabled: true },
      success_url: `${appUrl}/app/eleve?success=true`,
      cancel_url: `${appUrl}/app/eleve?canceled=true`,
      metadata: {
        clerkUserId: student.id,
        type: 'regularisation',
        originalPaymentId: paiement.id,
        stripe_account: stripeAccount,
      },
      customer_email: student.email
    });

    if (!session.url) return { success: false, error: "Erreur lors de la création du lien de paiement" };

    const { sendPaymentReminderEmail } = await import('@/lib/mail');
    const result = await sendPaymentReminderEmail(student.email, student.first_name || 'Élève', session.url);

    if (!result.success) {
      return { success: false, error: String(result.error) };
    }

    return { success: true };
  } catch (error: any) {
    console.error("sendPaymentReminderWithLinkAction error:", error);
    return { success: false, error: String(error) };
  }
}

export async function linkTypoRegistrationAction(typoEmail: string) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return { success: false, error: "Vous devez être connecté pour effectuer cette action." };
    }

    const cleanTypoEmail = typoEmail.trim().toLowerCase();

    // 1. Récupérer le bon email de l'utilisateur connecté sur Clerk
    const clerkUser = await currentUser();
    if (!clerkUser) {
      return { success: false, error: "Utilisateur Clerk non trouvé." };
    }
    const correctEmail = clerkUser.primaryEmailAddress?.emailAddress?.toLowerCase();
    if (!correctEmail) {
      return { success: false, error: "Adresse email Clerk introuvable." };
    }

    // 2. Chercher les candidats correspondants dans la base de données
    const { data: candidates, error: fetchErr } = await supabaseAdmin
      .from('etudiants')
      .select('id, email, clerk_user_id')
      .eq('email', cleanTypoEmail);

    if (fetchErr || !candidates || candidates.length === 0) {
      return {
        success: false,
        error: "Aucune inscription trouvée avec cet e-mail. Veuillez vérifier l'orthographe exacte saisie lors du paiement."
      };
    }

    // 3. Mettre à jour l'étudiant (et sa fratrie éventuelle) avec le bon e-mail et lier son compte Clerk ID
    const { error: updateErr } = await supabaseAdmin
      .from('etudiants')
      .update({
        email: correctEmail,
        clerk_user_id: userId
      })
      .eq('email', cleanTypoEmail);

    if (updateErr) {
      console.error("[LINK_ERROR] Failed to update student record:", updateErr);
      return { success: false, error: "Erreur technique lors de la mise à jour de votre inscription." };
    }

    console.log(`[LINK_SUCCESS] Linked typo email ${cleanTypoEmail} to ${correctEmail} for Clerk ID ${userId}`);
    return { success: true, message: "Votre inscription a été associée avec succès !" };
  } catch (err: any) {
    console.error("[LINK_ACTION_ERROR]", err);
    try {
      const { logSystemError } = await import('@/lib/error-logger');
      await logSystemError('Link Typo Email Action', err);
    } catch { }
    return { success: false, error: "Une erreur interne s'est produite lors de la liaison." };
  }
}

export async function fetchStudentBillingDataAction(studentId: string) {
  try {
    const { data: etudiant } = await supabaseAdmin
      .from('etudiants')
      .select('id, email, first_name, last_name')
      .eq('id', studentId)
      .maybeSingle();

    if (!etudiant) {
      return { success: true, data: { payments: [], inscriptions: [], total_expected: 0, total_paid: 0, reste_a_payer: 0 } };
    }

    const getBaseEmail = (e: string) => {
      if (!e) return '';
      const [local, domain] = e.toLowerCase().split('@');
      if (!domain) return e.toLowerCase();
      return `${local.split('+')[0]}@${domain}`;
    };

    const baseEmail = getBaseEmail(etudiant.email);

    let familyIds: string[] = [studentId];
    let familyStudents: any[] = [etudiant];

    if (baseEmail) {
      const { data } = await supabaseAdmin
        .from('etudiants')
        .select('id, first_name, last_name, email')
        .eq('email', baseEmail);
      
      if (data && data.length > 0) {
        familyStudents = data;
        familyIds = Array.from(new Set([studentId, ...data.map(m => m.id)]));
      }
    }

    const { data: inscriptions } = await supabaseAdmin
      .from('inscriptions')
      .select(`
        id,
        etudiant_id,
        formation_id,
        academic_year,
        status,
        paid_status,
        created_at,
        expected_amount,
        formations (title, price, slug),
        classes (name, type)
      `)
      .in('etudiant_id', familyIds)
      .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation']);

    const { data: payments } = await supabaseAdmin
      .from('paiements')
      .select(`
        *,
        inscriptions (
          formations (title),
          classes (name)
        )
      `)
      .in('etudiant_id', familyIds)
      .order('created_at', { ascending: false });

    const seen = new Set<string>();
    const uniquePayments = (payments || []).filter((p: any) => {
      const key = p.stripe_session_id || p.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const getBillingStudent = (etudiantId: string) => {
      const student = (familyStudents || []).find((f: any) => f.id === etudiantId);
      return {
        firstName: student?.first_name,
        lastName: student?.last_name,
        email: student?.email || etudiant.email,
      };
    };

    const currentYear = getCurrentAcademicYear();

    const billingInscriptions = pickBillingInscriptions(
      (inscriptions || []).map((ins: any) => {
        const formation = unwrapRelation(ins.formations) as { title?: string; price?: number } | null;
        return {
          ...ins,
          formations: formation,
          formation_title: formation?.title || null,
          // Année vide → année courante pour fusionner les doublons mal renseignés
          academic_year: ins.academic_year || currentYear,
        };
      }),
      getBillingStudent,
    );

    // Un seul checkout cs_ par élève (le plus ancien) + mensualités in_…
    const deduplicatedPayments = pickBillingPayments(uniquePayments, getBillingStudent);

    let total_expected = 0;
    const enrichedInscriptions = billingInscriptions.map((ins: any) => {
      const formation = unwrapRelation(ins.formations) as { title?: string; price?: number; slug?: string } | null;
      const fallbackPrice = formation?.price != null ? Number(formation.price) : 0;
      const enseignant = isFormationEnseignante({
        slug: formation?.slug,
        title: formation?.title,
      });
      const needsManualTariff = enseignant && (ins.expected_amount == null || ins.expected_amount === '');
      const expected = needsManualTariff
        ? 0
        : resolveBillingExpectedAmount(ins.expected_amount, enseignant ? null : fallbackPrice);

      total_expected += expected;

      return {
        id: ins.id,
        studentId: ins.etudiant_id,
        status: ins.status,
        paidStatus: ins.paid_status,
        expectedAmount: expected,
        rawExpectedAmount: ins.expected_amount == null ? null : Number(ins.expected_amount),
        isFormationEnseignant: enseignant,
        needsManualTariff,
        formationSlug: formation?.slug || null,
        formationTitle: formation?.title || 'Formation ISHES',
        className: (unwrapRelation(ins.classes) as { name?: string } | null)?.name || '',
        classType: (unwrapRelation(ins.classes) as { type?: string } | null)?.type || 'distanciel',
        studentName: (() => {
          const student = (familyStudents || []).find((f: any) => f.id === ins.etudiant_id);
          return student ? `${student.first_name || ''} ${student.last_name || ''}`.trim() : 'Élève';
        })()
      };
    });

    const family_total_paid = sumSucceededBillingPayments(deduplicatedPayments);
    const family_reste_a_payer = Math.max(0, total_expected - family_total_paid);

    const studentTotals = billingTotalsForStudent(
      studentId,
      enrichedInscriptions,
      deduplicatedPayments,
    );

    const { parsePromoNoteFromPayment } = await import('@/lib/stripe-promo');
    const paymentsForClient = deduplicatedPayments.map((p: any) => {
      const student = getBillingStudent(p.etudiant_id);
      const promo = parsePromoNoteFromPayment(p.error_message);
      return {
        ...p,
        studentName: student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() : '',
        isStripePayment: isLiveStripePayment(p),
        isManualPayment: isManualBillingPayment(p),
        promoCode: promo?.code || null,
        promoDiscountEuros: promo?.discountEuros || null,
      };
    });
    const billingPromo = paymentsForClient.find(
      (p: { promoCode?: string | null }) => Boolean(p.promoCode),
    );

    return {
      success: true,
      data: {
        payments: paymentsForClient,
        inscriptions: enrichedInscriptions,
        total_expected: studentTotals.totalExpected,
        total_paid: studentTotals.totalPaid,
        reste_a_payer: studentTotals.resteAPayer,
        family_total_expected: total_expected,
        family_total_paid,
        family_reste_a_payer,
        family_member_count: familyIds.length,
        promo_code: billingPromo?.promoCode || null,
        promo_discount_euros: billingPromo?.promoDiscountEuros ?? null,
      }
    };
  } catch (err) {
    console.error('Fetch Student Billing Data Error:', err);
    return { success: false, error: 'Failed to fetch student billing data' };
  }
}

/**
 * URL facture / reçu Stripe pour un paiement de la famille connectée.
 * - Checkout cs_… → facture PDF si dispo, sinon reçu de paiement
 * - Facture d’abonnement in_… → PDF / page hébergée
 */
export async function getStudentStripeReceiptUrlAction(paymentId: string): Promise<{
  success: boolean;
  url?: string;
  error?: string;
}> {
  try {
    const { userId } = await auth();
    const user = await currentUser();
    if (!userId || !user) {
      return { success: false, error: 'Non connecté.' };
    }

    if (!paymentId) {
      return { success: false, error: 'Paiement introuvable.' };
    }

    const { data: payment } = await supabaseAdmin
      .from('paiements')
      .select('*')
      .eq('id', paymentId)
      .maybeSingle();

    if (!payment) {
      return { success: false, error: 'Paiement introuvable.' };
    }

    if (!isLiveStripePayment(payment)) {
      return { success: false, error: 'Aucune facture Stripe pour ce règlement.' };
    }

    const email =
      user.primaryEmailAddress?.emailAddress ||
      user.emailAddresses?.[0]?.emailAddress ||
      '';
    const baseEmail = email.includes('@')
      ? `${email.toLowerCase().split('@')[0].split('+')[0]}@${email.toLowerCase().split('@')[1]}`
      : '';

    const familyIds = new Set<string>();
    const { data: byClerk } = await supabaseAdmin
      .from('etudiants')
      .select('id')
      .eq('clerk_user_id', userId);
    (byClerk || []).forEach((m: any) => familyIds.add(m.id));

    if (baseEmail) {
      const { data: byEmail } = await supabaseAdmin
        .from('etudiants')
        .select('id')
        .eq('email', baseEmail);
      (byEmail || []).forEach((m: any) => familyIds.add(m.id));
    }

    if (!familyIds.has(payment.etudiant_id)) {
      return { success: false, error: 'Accès non autorisé à ce paiement.' };
    }

    const url = await resolveStripeReceiptUrl(
      String(payment.stripe_session_id),
      await inferPaymentStripeAccount(payment),
    );
    if (!url) {
      return { success: false, error: 'Facture Stripe indisponible pour le moment.' };
    }

    return { success: true, url };
  } catch (err) {
    console.error('[getStudentStripeReceiptUrlAction]', err);
    return { success: false, error: 'Impossible de récupérer la facture Stripe.' };
  }
}

/** Facture / reçu Stripe depuis le profil admin (n’importe quel élève). */
export async function getAdminStripeReceiptUrlAction(paymentId: string): Promise<{
  success: boolean;
  url?: string;
  error?: string;
}> {
  try {
    const { userId } = await auth();
    if (!userId) {
      return { success: false, error: 'Non autorisé.' };
    }

    if (!paymentId) {
      return { success: false, error: 'Paiement introuvable.' };
    }

    const { data: payment } = await supabaseAdmin
      .from('paiements')
      .select('*')
      .eq('id', paymentId)
      .maybeSingle();

    if (!payment) {
      return { success: false, error: 'Paiement introuvable.' };
    }

    if (!isLiveStripePayment(payment)) {
      return { success: false, error: 'Aucune facture Stripe pour ce règlement.' };
    }

    const url = await resolveStripeReceiptUrl(
      String(payment.stripe_session_id),
      await inferPaymentStripeAccount(payment),
    );
    if (!url) {
      return { success: false, error: 'Facture Stripe indisponible pour le moment.' };
    }

    return { success: true, url };
  } catch (err) {
    console.error('[getAdminStripeReceiptUrlAction]', err);
    return { success: false, error: 'Impossible de récupérer la facture Stripe.' };
  }
}

/** Compte Stripe du paiement : DB → sinon formation → sinon distanciel (historique). */
async function inferPaymentStripeAccount(payment: {
  stripe_account?: string | null;
  etudiant_id?: string | null;
}): Promise<'distanciel' | 'presentiel'> {
  if (payment.stripe_account) {
    return normalizeStoredStripeAccount(payment.stripe_account);
  }
  if (!payment.etudiant_id) return 'distanciel';
  try {
    const { data: ins } = await supabaseAdmin
      .from('inscriptions')
      .select('formations(type)')
      .eq('etudiant_id', payment.etudiant_id)
      .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const formation = Array.isArray(ins?.formations) ? ins?.formations[0] : ins?.formations;
    return resolveStripeAccount({
      formationType: (formation as { type?: string } | null)?.type || null,
    });
  } catch {
    return 'distanciel';
  }
}

async function resolveStripeReceiptUrl(
  stripeRef: string,
  account: ReturnType<typeof normalizeStoredStripeAccount> = 'distanciel',
): Promise<string | null> {
  const id = String(stripeRef || '').trim();
  if (!id || id.startsWith('manual_')) return null;

  const stripe = getStripeClient(account, { legacyApi: true });

  // Facture d’abonnement / webhook invoice.*
  if (id.startsWith('in_')) {
    const invoice = await stripe.invoices.retrieve(id);
    return invoice.invoice_pdf || invoice.hosted_invoice_url || null;
  }

  // Checkout Session (paiement unique ou 1ʳᵉ mensualité)
  if (id.startsWith('cs_')) {
    const session = await stripe.checkout.sessions.retrieve(id, {
      expand: ['invoice', 'payment_intent.latest_charge'],
    });

    const inv = session.invoice;
    if (inv && typeof inv === 'object') {
      const pdf = (inv as Stripe.Invoice).invoice_pdf;
      const hosted = (inv as Stripe.Invoice).hosted_invoice_url;
      if (pdf) return pdf;
      if (hosted) return hosted;
    }
    if (typeof inv === 'string') {
      const invoice = await stripe.invoices.retrieve(inv);
      if (invoice.invoice_pdf) return invoice.invoice_pdf;
      if (invoice.hosted_invoice_url) return invoice.hosted_invoice_url;
    }

    const pi = session.payment_intent;
    if (pi && typeof pi === 'object') {
      const charge = (pi as Stripe.PaymentIntent).latest_charge;
      if (charge && typeof charge === 'object') {
        const receipt = (charge as Stripe.Charge).receipt_url;
        if (receipt) return receipt;
      }
      if (typeof charge === 'string') {
        const ch = await stripe.charges.retrieve(charge);
        if (ch.receipt_url) return ch.receipt_url;
      }
    }
    if (typeof pi === 'string') {
      const intent = await stripe.paymentIntents.retrieve(pi, {
        expand: ['latest_charge'],
      });
      const charge = intent.latest_charge;
      if (charge && typeof charge === 'object' && (charge as Stripe.Charge).receipt_url) {
        return (charge as Stripe.Charge).receipt_url;
      }
    }

    return null;
  }

  // PaymentIntent direct
  if (id.startsWith('pi_')) {
    const intent = await stripe.paymentIntents.retrieve(id, {
      expand: ['latest_charge'],
    });
    const charge = intent.latest_charge;
    if (charge && typeof charge === 'object') {
      return (charge as Stripe.Charge).receipt_url || null;
    }
    return null;
  }

  return null;
}

export async function addManualSettlePaymentAction(studentId: string, amount: number, method: string) {
  try {
    const authResult = await auth();
    if (!authResult.userId) {
      return { success: false, error: "Non autorisé." };
    }

    if (!amount || amount <= 0) {
      return { success: false, error: "Le montant doit être supérieur à 0." };
    }

    // Même logique que la page Facturation (addManualPaymentAction)
    return addManualPaymentAction(studentId, amount, method);
  } catch (error: any) {
    console.error("[addManualSettlePaymentAction] Exception:", error);
    return { success: false, error: "Erreur interne." };
  }
}

/** Saisie / mise à jour du montant dû (tarif sur devis) pour une inscription enseignant. */
export async function updateInscriptionExpectedAmountAction(
  studentId: string,
  inscriptionId: string,
  amount: number,
) {
  try {
    const authResult = await auth();
    if (!authResult.userId) {
      return { success: false, error: "Non autorisé." };
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, error: "Le montant dû doit être supérieur à 0." };
    }

    const { data: inscription, error: fetchError } = await supabaseAdmin
      .from('inscriptions')
      .select('id, etudiant_id, formations (title, slug)')
      .eq('id', inscriptionId)
      .eq('etudiant_id', studentId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!inscription) {
      return { success: false, error: "Inscription introuvable." };
    }

    const formation = unwrapRelation((inscription as any).formations) as { title?: string; slug?: string } | null;
    if (!isFormationEnseignante({ slug: formation?.slug, title: formation?.title })) {
      return {
        success: false,
        error: "La saisie manuelle du tarif est réservée aux formations enseignant.",
      };
    }

    const { error } = await supabaseAdmin
      .from('inscriptions')
      .update({ expected_amount: amount })
      .eq('id', inscriptionId)
      .eq('etudiant_id', studentId);

    if (error) throw error;

    await syncStudentPaidStatus(studentId);
    return { success: true };
  } catch (err: any) {
    console.error("[updateInscriptionExpectedAmountAction]", err);
    return { success: false, error: err?.message || "Impossible d'enregistrer le montant dû." };
  }
}

/**
 * Fonction de synchronisation absolue : Calcule le reste à payer et force le statut de toutes
 * les inscriptions actives à la réalité mathématique (paye, partiel, impaye).
 */
export async function syncStudentPaidStatus(studentId: string) {
  try {
    const billingRes = await fetchStudentBillingDataAction(studentId);
    if (!billingRes.success || !billingRes.data) return;

    const { reste_a_payer, total_paid, inscriptions } = billingRes.data;
    const studentIns = (inscriptions || []).filter((ins: any) => ins.studentId === studentId);
    if (studentIns.length === 0) return;

    const needsManualTariff = studentIns.some((ins: any) => ins.needsManualTariff);
    const targetStatus = resolveInscriptionPaidStatus(total_paid, reste_a_payer, { needsManualTariff });

    await supabaseAdmin
      .from('inscriptions')
      .update({ paid_status: targetStatus })
      .eq('etudiant_id', studentId)
      .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation']);

  } catch (err) {
    console.error("[syncStudentPaidStatus] Erreur:", err);
  }
}

export async function fetchUsersLoginsAction() {
  try {
    const { clerkClient } = await import("@clerk/nextjs/server");
    const client = await clerkClient();
    const users = await client.users.getUserList({ limit: 500 });
    
    // Map email to boolean (has connected)
    const loginMap: Record<string, boolean> = {};
    for (const u of users.data) {
      if (u.emailAddresses && u.emailAddresses.length > 0) {
        const email = u.emailAddresses[0].emailAddress.toLowerCase();
        // If lastSignInAt is not null, they have logged in at least once
        loginMap[email] = u.lastSignInAt !== null;
      }
    }
    
    return { success: true, data: loginMap };
  } catch (err) {
    console.error("Fetch Users Logins Error:", err);
    return { success: false, data: {} };
  }
}

export async function deletePaymentAction(paymentId: string, studentId: string) {
  try {
    const authResult = await auth();
    const adminId = authResult.userId;
    if (!adminId) return { success: false, error: "Non autorisé." };

    // Même règle d'accès que le reste de l'admin (e-mail administrateur),
    // ou rôle « admin » en base. Avant, seul le rôle en base était accepté :
    // la secrétaire ne pouvait donc pas supprimer une saisie erronée.
    const user = await currentUser();
    const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || '';
    let isAdmin = isAdminEmail(email);
    if (!isAdmin) {
      const { data: adminUser } = await supabaseAdmin.from('etudiants').select('role').eq('clerk_user_id', adminId).maybeSingle();
      isAdmin = adminUser?.role === 'admin';
    }
    if (!isAdmin) return { success: false, error: "Non autorisé : seul un compte administrateur peut supprimer un paiement." };

    // Seuls les paiements manuels peuvent être supprimés pour des raisons de sécurité
    const { data: payment } = await supabaseAdmin.from('paiements').select('stripe_session_id').eq('id', paymentId).maybeSingle();
    if (!payment) return { success: false, error: "Paiement introuvable." };
    if (!payment.stripe_session_id || !payment.stripe_session_id.startsWith('manual_')) {
      return { success: false, error: "Seuls les paiements manuels peuvent être supprimés." };
    }

    const { error } = await supabaseAdmin.from('paiements').delete().eq('id', paymentId);
    if (error) throw error;

    // Recalculer le statut après suppression
    await syncStudentPaidStatus(studentId);

    return { success: true };
  } catch (error) {
    console.error("[deletePaymentAction] Erreur:", error);
    return { success: false, error: "Erreur lors de la suppression." };
  }
}

export async function fetchManualBalancesAction() {
  try {
    const { data: students, error } = await supabaseAdmin
      .from('etudiants')
      .select(`
        id, first_name, last_name, email, phone, status,
        paiements (id, amount, stripe_session_id, status, created_at, error_message),
        inscriptions (
          id, status, paid_status, expected_amount, academic_year, created_at, formation_id,
          formations (id, title, price, type),
          classes (name)
        )
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const manualBalances = students.map((s: any) => {
      const isManualCreated = String(s.id).startsWith('manual_');
      const hasManualPayments = s.paiements?.some((p: any) => p.stripe_session_id?.startsWith('manual_'));
      
      if (!isManualCreated && !hasManualPayments) return null;

      const billingInscriptions = pickBillingInscriptions(
        (s.inscriptions || []).map((ins: any) => {
          const formation = unwrapRelation(ins.formations) as { id?: string; title?: string; price?: number } | null;
          return {
            ...ins,
            formations: formation,
            etudiant_id: s.id,
            formation_id: formation?.id || ins.formation_id || null,
            formation_title: formation?.title || null,
            academic_year: ins.academic_year || getCurrentAcademicYear(),
            created_at: ins.created_at || null,
            status: ins.status || 'actif',
          };
        }),
        () => ({ firstName: s.first_name, lastName: s.last_name, email: s.email }),
      );

      const totalDue = billingInscriptions.reduce((acc: number, ins: any) => {
        const formation = unwrapRelation(ins.formations) as { price?: number } | null;
        const expected = resolveBillingExpectedAmount(ins.expected_amount, formation?.price);
        return acc + expected;
      }, 0);
      const pickedPayments = pickBillingPayments(s.paiements || [], () => ({
        firstName: s.first_name,
        lastName: s.last_name,
        email: s.email,
      }));
      const totalPaid = sumSucceededBillingPayments(pickedPayments);

      return {
        id: s.id,
        first_name: s.first_name,
        last_name: s.last_name,
        email: s.email,
        phone: s.phone,
        totalDue,
        totalPaid,
        balance: Math.max(0, totalDue - totalPaid),
        inscriptions: billingInscriptions.map((i: any) => ({
          title: i.formations?.title,
          price: i.expected_amount != null ? Number(i.expected_amount) : i.formations?.price,
          type: i.formations?.type,
          class: i.classes?.name
        })) || [],
        paiements: pickedPayments
      };
    }).filter(Boolean);

    return { success: true, data: manualBalances };
  } catch (err: any) {
    console.error("fetchManualBalancesAction error:", err);
    return { success: false, error: "Failed to fetch manual balances" };
  }
}

export async function addManualPaymentAction(studentId: string, amount: number, method: string) {
  try {
    // Lier l'acompte à une inscription enseignant ouverte si possible (historique plus clair).
    const { data: openInscriptions } = await supabaseAdmin
      .from('inscriptions')
      .select('id, expected_amount, formations (title, slug)')
      .eq('etudiant_id', studentId)
      .in('status', ['valide', 'actif', 'en_attente', 'en_attente_daffectation']);

    const enseignantIns = (openInscriptions || []).find((ins: any) => {
      const formation = unwrapRelation(ins.formations) as { title?: string; slug?: string } | null;
      return isFormationEnseignante({ slug: formation?.slug, title: formation?.title });
    });

    const { error } = await supabaseAdmin.from('paiements').insert({
      etudiant_id: studentId,
      amount: amount,
      currency: 'EUR',
      status: 'succeeded',
      stripe_session_id: `manual_${method}_${Date.now()}`,
      error_message: `Paiement Manuel (${method})`,
      ...(enseignantIns?.id ? { inscription_id: enseignantIns.id } : {}),
    });

    if (error) throw error;

    await syncStudentPaidStatus(studentId);

    return { success: true };
  } catch (err: any) {
    console.error("addManualPaymentAction error:", err);
    return { success: false, error: "Failed to add manual payment" };
  }
}


// Met à jour le nom du professeur pour une classe
export async function updateClassTeacherAction(externalId: number, teacherName: string) {
  try {
    const { error } = await supabaseAdmin
      .from('classes')
      .update({ teacher_name: teacherName })
      .eq('external_id', externalId);

    if (error) throw error;
    return { success: true };
  } catch (err: any) {
    console.error("Update Teacher Name Error:", err);
    return { success: false, error: err.message || "Failed to update teacher name" };
  }
}

/** Planning distanciel : maj professeur sur les classes liées (external_id et/ou slug formation). */
export async function updateDistanceSlotTeacherAction(params: {
  externalIds?: number[];
  formationSlugs?: string[];
  teacherName: string;
}) {
  try {
    const teacherName = String(params.teacherName || "").trim();
    const externalIds = (params.externalIds || []).filter((id) => Number.isInteger(id));
    const formationSlugs = (params.formationSlugs || [])
      .map((s) => String(s || "").trim())
      .filter(Boolean);

    if (externalIds.length === 0 && formationSlugs.length === 0) {
      return {
        success: false,
        error: "Ce créneau n'est lié à aucune classe en base : impossible d'enregistrer le professeur.",
      };
    }

    let updated = 0;

    if (externalIds.length > 0) {
      const { data, error } = await supabaseAdmin
        .from("classes")
        .update({ teacher_name: teacherName || null })
        .in("external_id", externalIds)
        .select("id");
      if (error) throw error;
      updated += data?.length || 0;
    }

    if (formationSlugs.length > 0) {
      const { data: formations, error: fErr } = await supabaseAdmin
        .from("formations")
        .select("id, slug")
        .in("slug", formationSlugs);
      if (fErr) throw fErr;
      const formationIds = (formations || []).map((f: any) => f.id).filter(Boolean);
      if (formationIds.length > 0) {
        const { data, error } = await supabaseAdmin
          .from("classes")
          .update({ teacher_name: teacherName || null })
          .in("formation_id", formationIds)
          .eq("is_active", true)
          .select("id");
        if (error) throw error;
        updated += data?.length || 0;
      }
    }

    if (updated === 0) {
      return {
        success: false,
        error: "Aucune classe active trouvée pour ce créneau.",
      };
    }

    return { success: true, updated };
  } catch (err: any) {
    console.error("Update Distance Slot Teacher Error:", err);
    return { success: false, error: err.message || "Failed to update teacher name" };
  }
}

/**
 * Ouverture d'un dossier (espace admin ou espace élève) : relit chez Stripe les
 * prélèvements de la famille et corrige la base tout de suite, sans attendre le
 * webhook ni la synchronisation nocturne. Renvoie `changed: true` si l'écran
 * doit être rechargé.
 *
 * Accès : administrateur, ou parent/élève connecté avec l'e-mail de la famille.
 * Ne fait aucun appel Stripe quand il n'y a rien à vérifier (tout est réglé,
 * aucun prélèvement en échec) ni plus d'une fois toutes les 2 minutes par famille.
 */
export async function refreshStudentStripePaymentsAction(
  studentId: string,
  opts: {
    /**
     * Clic sur « Actualiser les paiements » : la vérification Stripe est faite même
     * si le dossier paraît à jour, avec un anti-rafale court.
     */
    force?: boolean;
  } = {},
): Promise<{
  success: boolean;
  changed: boolean;
  /** Prélèvements « échoué » passés en « réglé ». */
  fixed?: number;
  /** Mensualités payées qui manquaient, ajoutées. */
  inserted?: number;
  error?: string;
}> {
  try {
    if (!studentId) return { success: false, changed: false, error: 'Élève introuvable.' };
    const user = await currentUser();
    const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || '';
    if (!user || !email) return { success: false, changed: false, error: 'Non connecté.' };

    const baseOf = (e: string) => {
      const [local, domain] = (e || '').toLowerCase().split('@');
      return domain ? `${local.split('+')[0]}@${domain}` : (e || '').toLowerCase();
    };

    const { data: etudiant } = await supabaseAdmin
      .from('etudiants')
      .select('id, email')
      .eq('id', studentId)
      .maybeSingle();
    if (!etudiant) return { success: false, changed: false, error: 'Élève introuvable.' };

    const familyEmail = baseOf(etudiant.email || '');
    if (!isAdminEmail(email) && (!familyEmail || baseOf(email) !== familyEmail)) {
      return { success: false, changed: false, error: 'Accès refusé.' };
    }

    let familyIds: string[] = [studentId];
    if (familyEmail) {
      const { data: family } = await supabaseAdmin.from('etudiants').select('id').eq('email', familyEmail);
      familyIds = Array.from(new Set([studentId, ...(family || []).map((m: { id: string }) => m.id)]));
    }

    // Rien à vérifier : aucun prélèvement en échec et plus rien à payer.
    const billing = await fetchStudentBillingDataAction(studentId);
    const hasFailedInvoice = (billing.data?.payments || []).some(
      (p: { status?: string; stripe_session_id?: string | null }) =>
        p.status === 'failed' && String(p.stripe_session_id || '').startsWith('in_'),
    );
    const familyReste = Number(billing.data?.family_reste_a_payer ?? billing.data?.reste_a_payer ?? 0);
    if (!opts.force && !hasFailedInvoice && familyReste <= 0) return { success: true, changed: false };

    const { refreshFamilyStripePayments, shouldRefreshFamilyNow, releaseFamilyRefresh, FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS } =
      await import('@/lib/stripe-family-refresh');
    const throttleKey = familyEmail || studentId;
    const allowed = opts.force
      ? shouldRefreshFamilyNow(throttleKey, Date.now(), FAMILY_REFRESH_MANUAL_MIN_INTERVAL_MS)
      : shouldRefreshFamilyNow(throttleKey);
    // Vérifié avec succès il y a un instant : la base est déjà à jour.
    if (!allowed) return { success: true, changed: false };

    let result: Awaited<ReturnType<typeof refreshFamilyStripePayments>>;
    try {
      result = await refreshFamilyStripePayments(familyIds);
    } catch (err) {
      releaseFamilyRefresh(throttleKey);
      throw err;
    }
    // Vérification incomplète : le prochain clic doit vraiment recontacter Stripe.
    if (result.errors.length) releaseFamilyRefresh(throttleKey);
    if (result.errors.length) {
      console.error('[refreshStudentStripePayments]', studentId, result.errors.slice(0, 5));
    }
    if (result.changed) {
      // Le statut « payé / partiel » se calcule par famille : on recalcule chaque membre.
      for (const id of new Set([...familyIds, ...result.touched])) {
        await syncStudentPaidStatus(id);
      }
      console.log(
        `[refreshStudentStripePayments] famille de ${studentId} : ${result.fixed} régularisé(s), ${result.inserted} ajouté(s), ${result.updated} mis à jour.`,
      );
    }
    // Clic manuel : si Stripe n'a pas pu être joint, on le dit au lieu d'afficher « à jour ».
    if (opts.force && !result.changed && result.errors.length) {
      return { success: false, changed: false, error: 'Stripe est injoignable pour le moment. Réessayez dans un instant.' };
    }
    return { success: true, changed: result.changed, fixed: result.fixed, inserted: result.inserted };
  } catch (err: any) {
    console.error('[refreshStudentStripePayments] Erreur:', err);
    return { success: false, changed: false, error: 'Vérification Stripe impossible.' };
  }
}

/** Anti-rafale de la synchronisation légère (par instance serveur). */
let lastRecentStripeSyncAt = 0;
const RECENT_STRIPE_SYNC_MIN_INTERVAL_MS = 3 * 60 * 1000;

/**
 * Synchronisation légère lancée à l'ouverture d'un écran admin (liste des élèves,
 * facturation) : les mensualités payées ces derniers jours et les prélèvements
 * refusés puis encaissés sont mis à jour sans attendre la tâche de nuit.
 * `changed` = l'écran doit être rechargé.
 */
export async function syncRecentStripePaymentsAction(): Promise<{ success: boolean; changed: boolean; error?: string }> {
  try {
    const user = await currentUser();
    const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || '';
    if (!email || !isAdminEmail(email)) {
      return { success: false, changed: false, error: 'Accès réservé aux administrateurs.' };
    }
    const now = Date.now();
    if (now - lastRecentStripeSyncAt < RECENT_STRIPE_SYNC_MIN_INTERVAL_MS) return { success: true, changed: false };
    lastRecentStripeSyncAt = now;

    const { syncRecentPaidInvoices } = await import('@/lib/stripe-invoice-sync');
    const report = await syncRecentPaidInvoices(7);
    for (const studentId of report.touchedStudents) {
      try {
        await syncStudentPaidStatus(studentId);
      } catch (e) {
        console.error('[syncRecentStripePayments] paid status', studentId, e);
      }
    }
    if (report.errors.length) {
      console.error('[syncRecentStripePayments]', report.errors.slice(0, 5));
    }
    const changed = report.inserted + report.updated + report.reconciledFailed > 0;
    if (changed) {
      console.log(
        `[syncRecentStripePayments] ${report.inserted} ajoutée(s), ${report.updated} mise(s) à jour, ${report.reconciledFailed} échec(s) régularisé(s).`,
      );
    }
    return { success: true, changed };
  } catch (err: any) {
    console.error('[syncRecentStripePayments] Erreur:', err);
    return { success: false, changed: false, error: 'Vérification Stripe impossible.' };
  }
}

/**
 * Rattrapage : relit les factures Stripe (Distance + Présentiel) des N derniers jours
 * et ajoute en base les mensualités réussies / échouées que le webhook aurait manquées.
 */
export async function syncStripeInvoicesAction(days = 60) {
  try {
    const user = await currentUser();
    const email = user?.primaryEmailAddress?.emailAddress || user?.emailAddresses?.[0]?.emailAddress || '';
    if (!email || !isAdminEmail(email)) {
      return { success: false, error: 'Accès réservé aux administrateurs.' };
    }

    const { syncStripeInvoices } = await import('@/lib/stripe-invoice-sync');
    const report = await syncStripeInvoices(days);

    for (const studentId of report.touchedStudents) {
      try {
        await syncStudentPaidStatus(studentId);
      } catch (e) {
        console.error('[syncStripeInvoices] paid status', studentId, e);
      }
    }

    if (report.errors.length) {
      await logSystemError('Stripe Invoice Sync', new Error(JSON.stringify(report.errors).slice(0, 2000)));
    }

    return { success: true, data: report };
  } catch (err: any) {
    console.error('Sync Stripe Invoices Error:', err);
    await logSystemError('Stripe Invoice Sync', err);
    return { success: false, error: err?.message || 'Synchronisation Stripe impossible' };
  }
}
