"use client";

import { useState, useEffect, useRef, Suspense, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { LogOut, LayoutDashboard, Users, BookOpen, Settings, CreditCard, FileText, Search, Mail, Phone, MapPin, Calendar, CheckCircle2, GraduationCap, X, ChevronRight, Download, Plus, Loader2, AlertCircle, History, Terminal, Send, Trash2, ExternalLink, RefreshCw } from "lucide-react";
import { PaymentSourceBadge } from "@/components/admin/PaymentSourceBadge";
import { fetchStudentsAction, createStudentManualAction, updateStudentAction, deleteStudentAction, fetchClassesAction, assignStudentToClassAction, fetchPaymentsByStudentAction, sendPaymentReminderAction, fetchStudentBillingDataAction, refreshStudentStripePaymentsAction, addManualSettlePaymentAction, updateInscriptionExpectedAmountAction, deletePaymentAction, fetchUsersLoginsAction, getAdminStripeReceiptUrlAction } from "@/app/actions/students";
import { isFormationEnseignante } from "@/lib/pricing";
import { LogoutButton } from "@/components/LogoutButton";
import { AdminSidebar } from "@/components/AdminSidebar";
import { cn } from "@/lib/utils";
import { UserButton } from "@clerk/nextjs";
import { getCurrentAcademicYear, getNextAcademicYear } from "@/lib/utils";
import { pickBillingPayments, sumSucceededBillingPayments, isLiveStripePayment, isTestStripePayment } from "@/lib/pricing";
import { matchesCourseModalityFilter, resolveCourseModality, type CourseModality, type CourseModalityFilter } from "@/lib/course-modality";
import { ModalityFilter } from "@/components/admin/ModalityFilter";

// Types
type StudentDetail = {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  avatar: string;
  dateJoined: string;
  enrolledClass: string;
  exactClassName?: string;
  activeFormations?: {
    id: string;
    classId?: string | null;
    formationId?: string | null;
    enrolledClass: string;
    exactClassName?: string;
  }[];
  classType: "distanciel" | "presentiel";
  status: "actif" | "inactif" | "en_attente" | "en_attente_daffectation" | "valide";
  parentName: string | null;
  address: string;
  lastPayment: string;
  paymentStatus: "a_jour" | "partiel" | "en_retard";
  classId?: string | null;
  hasConnected?: boolean;
};

function studentModalities(student: StudentDetail): CourseModality[] {
  const found = new Set<CourseModality>();
  const add = (modality: CourseModality | null) => {
    if (modality) found.add(modality);
  };
  add(resolveCourseModality({
    classType: student.classType,
    formationTitle: student.enrolledClass,
    className: student.exactClassName,
  }));
  for (const formation of student.activeFormations || []) {
    add(resolveCourseModality({
      formationTitle: formation.enrolledClass,
      className: formation.exactClassName,
    }));
  }
  return [...found];
}

function EtudiantsContent() {
  const searchParams = useSearchParams();
  const studentIdFromUrl = searchParams.get("id");

  const [students, setStudents] = useState<StudentDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<CourseModalityFilter>("tous");
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const selectedStudentIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedStudentIdRef.current = selectedStudentId;
  }, [selectedStudentId]);
  
  const [billingData, setBillingData] = useState<{
    totalExpected: number;
    totalPaid: number;
    resteAPayer: number;
    inscriptions: any[];
    familyTotalExpected: number;
    familyTotalPaid: number;
    familyResteAPayer: number;
    familyMemberCount: number;
    promoCode: string | null;
    promoDiscountEuros: number | null;
  }>({
    totalExpected: 0,
    totalPaid: 0,
    resteAPayer: 0,
    inscriptions: [],
    familyTotalExpected: 0,
    familyTotalPaid: 0,
    familyResteAPayer: 0,
    familyMemberCount: 1,
    promoCode: null,
    promoDiscountEuros: null,
  });
  
  const [payments, setPayments] = useState<any[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(false);
  // Bouton « Actualiser les paiements » de la fiche élève
  const [refreshingStripe, setRefreshingStripe] = useState(false);
  const [refreshStripeMsg, setRefreshStripeMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Etat pour le règlement manuel du Reste à Payer
  const [settleAmount, setSettleAmount] = useState("");
  const [settleMethod, setSettleMethod] = useState("liquide");
  const [isSettling, setIsSettling] = useState(false);
  const [enseignantDebtDrafts, setEnseignantDebtDrafts] = useState<Record<string, string>>({});
  const [savingEnseignantDebtId, setSavingEnseignantDebtId] = useState<string | null>(null);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);

  // Only current and next academic year
  const currentAcademicYear = getCurrentAcademicYear();
  const nextAcademicYear = getNextAcademicYear();
  const academicYearOptions = [currentAcademicYear, nextAcademicYear];
  const [selectedYear, setSelectedYear] = useState<string>(currentAcademicYear);

  // Modal State
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showScolariteModal, setShowScolariteModal] = useState(false);
  const [scolariteInscriptionId, setScolariteInscriptionId] = useState<string | null>(null);
  const [scolariteFormationId, setScolariteFormationId] = useState<string | null>(null);
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [messageContent, setMessageContent] = useState("");
  const [messageSending, setMessageSending] = useState(false);
  const [messageSent, setMessageSent] = useState(false);
  const [chatHistory, setChatHistory] = useState<any[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [classes, setClasses] = useState<any[]>([]);
  const [classSearchQuery, setClassSearchQuery] = useState("");
  const [targetClassId, setTargetClassId] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSendingReminder, setIsSendingReminder] = useState(false);
  const [isDeletingStudent, setIsDeletingStudent] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isExporting, setIsExporting] = useState<string | null>(null);
  const [popupMsg, setPopupMsg] = useState<{ title: string, desc: string, type: 'success' | 'error' } | null>(null);
  const [customExpectedAmount, setCustomExpectedAmount] = useState<number | "">("");

  // Pagination for DOM performance
  const [visibleCount, setVisibleCount] = useState(50);

  const [formData, setFormData] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    address: "",
    payment_status: "en_attente",
    payment_method: "virement",
    amount_paid: ""
  });

  const fetchStudents = async () => {
    setLoading(true);
    try {
      const [result, loginsResult] = await Promise.all([
        fetchStudentsAction(selectedYear),
        fetchUsersLoginsAction()
      ]);
      const loginMap = loginsResult.success ? (loginsResult.data as Record<string, boolean>) : {};

      if (result.success && result.data) {
        const formatted = result.data.map((s: any) => {
          const latestInscription = 
            s.inscriptions?.find((ins: any) => ins.academic_year === selectedYear && (ins.status === 'actif' || ins.status === 'valide')) ||
            s.inscriptions?.find((ins: any) => ins.academic_year === selectedYear) ||
            s.inscriptions?.find((ins: any) => ins.status === 'actif' || ins.status === 'valide') ||
            s.inscriptions?.[0];

          const activeInscriptions = s.inscriptions?.filter((ins: any) => 
            (ins.academic_year === selectedYear && (ins.status === 'actif' || ins.status === 'valide'))
          ) || [];
          if (activeInscriptions.length === 0 && latestInscription) activeInscriptions.push(latestInscription);

          const getCleanEmail = (e: string) => {
            if (!e) return "";
            const parts = e.split('@');
            if (parts.length !== 2) return e;
            const username = parts[0].split('+')[0];
            return `${username}@${parts[1]}`;
          };

          return {
            id: s.id,
            firstName: String(s.first_name || "").replace(/\s+/g, " ").trim(),
            lastName: String(s.last_name || "").replace(/\s+/g, " ").trim(),
            name: `${s.first_name || ''} ${s.last_name || ''}`.replace(/\s+/g, " ").trim() || (s.email ? s.email.split('@')[0] : 'Sans nom'),
            email: s.email ? getCleanEmail(s.email) : "",
            phone: s.phone || "Non renseigné",
            avatar: ((s.first_name?.[0] || "") + (s.last_name?.[0] || "")).toUpperCase() || (s.email ? s.email[0].toUpperCase() : "?"),
            dateJoined: new Date(s.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }),
            enrolledClass:
              (Array.isArray(latestInscription?.formations) ? latestInscription?.formations[0]?.title : latestInscription?.formations?.title) ||
              (Array.isArray(latestInscription?.classes)
                ? (Array.isArray(latestInscription.classes[0]?.formations) ? latestInscription.classes[0].formations[0]?.title : latestInscription.classes[0]?.formations?.title)
                : (Array.isArray(latestInscription?.classes?.formations) ? latestInscription.classes.formations[0]?.title : latestInscription?.classes?.formations?.title)
              ) ||
              (Array.isArray(latestInscription?.classes) ? latestInscription?.classes[0]?.name : latestInscription?.classes?.name) ||
              "Non affecté",
            exactClassName: (Array.isArray(latestInscription?.classes) ? latestInscription?.classes[0]?.name : latestInscription?.classes?.name) || undefined,
            activeFormations: activeInscriptions.map((ins: any) => ({
              id: ins.id,
              classId: ins.class_id,
              formationId: ins.formation_id
                || (Array.isArray(ins.formations) ? ins.formations[0]?.id : ins.formations?.id)
                || null,
              enrolledClass:
                (Array.isArray(ins.formations) ? ins.formations[0]?.title : ins.formations?.title) ||
                (Array.isArray(ins.classes)
                  ? (Array.isArray(ins.classes[0]?.formations) ? ins.classes[0].formations[0]?.title : ins.classes[0]?.formations?.title)
                  : (Array.isArray(ins.classes?.formations) ? ins.classes.formations[0]?.title : ins.classes?.formations?.title)
                ) ||
                (Array.isArray(ins.classes) ? ins.classes[0]?.name : ins.classes?.name) ||
                "Non affecté",
              exactClassName: (Array.isArray(ins.classes) ? ins.classes[0]?.name : ins.classes?.name) || undefined,
            })),
            classType:
              (Array.isArray(latestInscription?.classes) ? latestInscription?.classes[0]?.type : latestInscription?.classes?.type) ||
              (Array.isArray(latestInscription?.formations) ? latestInscription?.formations[0]?.type : latestInscription?.formations?.type) ||
              "distanciel",
            status: s.status || "en_attente",
            parentName: null,
            address: s.address || "Adresse non renseignée",
            lastPayment:
              latestInscription?.paid_status === 'paye' || latestInscription?.paid_status === 'partiel'
                ? (String(s.id).startsWith('manual_') ? "Manuel" : "Stripe")
                : "Aucun",
            // Ne plus forcer « À JOUR » pour les dossiers manuels (formations enseignant sur devis).
            paymentStatus: (() => {
              const ps = String(latestInscription?.paid_status || '').toLowerCase();
              if (ps === 'paye') return 'a_jour' as const;
              if (ps === 'partiel') return 'partiel' as const;
              return 'en_retard' as const;
            })(),
            classId: latestInscription?.class_id || null,
            hasConnected: !!(s.email && loginMap[s.email.toLowerCase()])
          };
        });

        setStudents(formatted);
        // Réf. (et non l'état capturé) : un rechargement en arrière-plan ne doit
        // jamais changer le dossier que l'admin a ouvert entre-temps.
        if (formatted.length > 0 && !selectedStudentIdRef.current) {
          if (studentIdFromUrl) {
            setSelectedStudentId(studentIdFromUrl);
          } else if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
            setSelectedStudentId(formatted[0].id);
          }
        }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStudents();
  }, [selectedYear]);

  // À l'ouverture de la page, en arrière-plan : mensualités payées récemment et
  // prélèvements refusés puis encaissés sont relus chez Stripe. Si quelque chose
  // a changé, la liste se recharge toute seule.
  // Toujours la version à jour de fetchStudents (année choisie au moment du rechargement).
  const fetchStudentsRef = useRef(fetchStudents);
  useEffect(() => {
    fetchStudentsRef.current = fetchStudents;
  });
  useEffect(() => {
    let cancelled = false;
    void runRecentStripeSync().then((changed) => {
      if (changed && !cancelled) void fetchStudentsRef.current();
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchStudentPayments = async (studentId: string, opts: { checkStripe?: boolean } = {}) => {
    setLoadingPayments(true);
    try {
      const result = await fetchStudentBillingDataAction(studentId);
      // À l'ouverture d'un dossier, en arrière-plan : le site revérifie chez Stripe
      // les prélèvements de cette famille (relance réussie, mensualité manquante).
      // S'il corrige quelque chose, le dossier se recharge tout seul.
      if (opts.checkStripe) {
        void refreshStudentStripePaymentsAction(studentId)
          .then(async (res) => {
            if (!res.changed) return;
            await fetchStudents();
            // L'admin a pu ouvrir un autre dossier entre-temps : ne pas l'écraser.
            if (selectedStudentIdRef.current === studentId) {
              await fetchStudentPayments(studentId);
            }
          })
          .catch(() => {});
      }
      if (result.success && result.data) {
        setPayments(result.data.payments || []);
        setBillingData({
          totalExpected: result.data.total_expected || 0,
          totalPaid: result.data.total_paid || 0,
          resteAPayer: result.data.reste_a_payer || 0,
          inscriptions: result.data.inscriptions || [],
          familyTotalExpected: result.data.family_total_expected || 0,
          familyTotalPaid: result.data.family_total_paid || 0,
          familyResteAPayer: result.data.family_reste_a_payer || 0,
          familyMemberCount: result.data.family_member_count || 1,
          promoCode: result.data.promo_code || null,
          promoDiscountEuros: result.data.promo_discount_euros ?? null,
        });
      } else {
        setPayments([]);
      }
    } catch (err) {
      console.error("Failed to load payments", err);
      setPayments([]);
    } finally {
      setLoadingPayments(false);
    }
  };

  /**
   * Bouton « Actualiser les paiements » : le site interroge Stripe tout de suite
   * pour cette famille (mensualité payée absente, prélèvement refusé puis encaissé)
   * et recharge le dossier.
   */
  const handleRefreshStudentPayments = async () => {
    const studentId = selectedStudentId;
    if (!studentId || refreshingStripe) return;
    setRefreshingStripe(true);
    setRefreshStripeMsg(null);
    try {
      const res = await refreshStudentStripePaymentsAction(studentId, { force: true });
      if (!res.success) {
        if (selectedStudentIdRef.current === studentId) {
          setRefreshStripeMsg({ ok: false, text: res.error || "Vérification Stripe impossible. Réessayez dans un instant." });
        }
        return;
      }
      if (res.changed) await fetchStudents();
      // L'admin a pu ouvrir un autre dossier entre-temps : ne pas l'écraser.
      if (selectedStudentIdRef.current !== studentId) return;
      await fetchStudentPayments(studentId);
      if (selectedStudentIdRef.current !== studentId) return;
      setRefreshStripeMsg({
        ok: true,
        text: res.changed
          ? "Paiements mis à jour depuis Stripe."
          : "Déjà à jour : aucun nouveau paiement chez Stripe.",
      });
    } catch {
      if (selectedStudentIdRef.current === studentId) {
        setRefreshStripeMsg({ ok: false, text: "Vérification Stripe impossible. Réessayez dans un instant." });
      }
    } finally {
      setRefreshingStripe(false);
    }
  };

  useEffect(() => {
    setRefreshStripeMsg(null);
    if (selectedStudentId) {
      fetchStudentPayments(selectedStudentId, { checkStripe: true });
    } else {
      setPayments([]);
      setBillingData({
        totalExpected: 0,
        totalPaid: 0,
        resteAPayer: 0,
        inscriptions: [],
        familyTotalExpected: 0,
        familyTotalPaid: 0,
        familyResteAPayer: 0,
        familyMemberCount: 1,
        promoCode: null,
        promoDiscountEuros: null,
      });
    }
  }, [selectedStudentId]);

  const handleManualSettle = async () => {
    if (!selectedStudentId || !settleAmount || isNaN(Number(settleAmount)) || Number(settleAmount) <= 0) return;
    setIsSettling(true);
    try {
      const result = await addManualSettlePaymentAction(selectedStudentId, Number(settleAmount), settleMethod);
      if (result.success) {
        setSettleAmount("");
        await fetchStudentPayments(selectedStudentId);
        await fetchStudents();
        setPopupMsg({
          title: "Acompte enregistré",
          desc: "Le règlement a été ajouté. Le déjà payé et le reste à payer ont été mis à jour.",
          type: "success",
        });
      } else {
        alert(result.error || "Erreur lors de l'enregistrement du règlement.");
      }
    } catch (err) {
      console.error(err);
      alert("Erreur système.");
    } finally {
      setIsSettling(false);
    }
  };

  const handleSaveEnseignantDebt = async (inscriptionId: string) => {
    if (!selectedStudentId) return;
    const raw = enseignantDebtDrafts[inscriptionId];
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Saisissez un montant dû supérieur à 0.");
      return;
    }
    setSavingEnseignantDebtId(inscriptionId);
    try {
      const result = await updateInscriptionExpectedAmountAction(selectedStudentId, inscriptionId, amount);
      if (result.success) {
        setEnseignantDebtDrafts((prev) => {
          const next = { ...prev };
          delete next[inscriptionId];
          return next;
        });
        await fetchStudentPayments(selectedStudentId);
        await fetchStudents();
        setPopupMsg({
          title: "Montant enregistré",
          desc: "La dette de la formation enseignant a été mise à jour. Vous pouvez maintenant saisir les acomptes.",
          type: "success",
        });
      } else {
        alert(result.error || "Impossible d'enregistrer le montant.");
      }
    } catch (err) {
      console.error(err);
      alert("Erreur système.");
    } finally {
      setSavingEnseignantDebtId(null);
    }
  };

  const handleDeletePayment = async (paymentId: string) => {
    if (!selectedStudentId) return;
    if (!confirm("Voulez-vous vraiment supprimer ce paiement manuel ? Cette action recalculera le statut financier de l'élève.")) return;
    
    try {
      const result = await deletePaymentAction(paymentId, selectedStudentId);
      if (result.success) {
        fetchStudentPayments(selectedStudentId);
      } else {
        alert(result.error || "Erreur lors de la suppression.");
      }
    } catch (err) {
      console.error(err);
      alert("Erreur système.");
    }
  };

  const handleDownloadStripeReceipt = async (paymentId: string) => {
    if (loadingReceiptId) return;
    setLoadingReceiptId(paymentId);
    try {
      const result = await getAdminStripeReceiptUrlAction(paymentId);
      if (result.success && result.url) {
        window.open(result.url, '_blank', 'noopener,noreferrer');
      } else {
        alert(result.error || "Facture Stripe indisponible.");
      }
    } catch (err) {
      console.error(err);
      alert("Impossible d'ouvrir la facture Stripe.");
    } finally {
      setLoadingReceiptId(null);
    }
  };

  const handleCreateStudent = async () => {
    if (!formData.first_name || !formData.last_name || !formData.email) return;
    setIsSubmitting(true);
    try {
      const result = await createStudentManualAction(formData);
      if (result.success) {
        setShowAddModal(false);
        resetForm();
        await fetchStudents();
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateStudent = async () => {
    if (!selectedStudentId || !formData.first_name) return;
    setIsSubmitting(true);
    try {
      const result = await updateStudentAction(selectedStudentId, formData);
      if (result.success) {
        setShowEditModal(false);
        await fetchStudents();
        await fetchStudentPayments(selectedStudentId);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendPaymentReminder = async () => {
    if (!selectedStudentId) return;
    setIsSendingReminder(true);
    try {
      const result = await sendPaymentReminderAction(selectedStudentId);
      if (result.success) {
        if (result.warning) {
          setPopupMsg({ title: "Invitation Envoyée !", desc: result.warning, type: "success" });
        } else {
          setPopupMsg({ title: "Succès !", desc: "Invitation Clerk envoyée (mail officiel de création de compte).", type: "success" });
        }
      } else {
        setPopupMsg({ title: "Erreur d'envoi", desc: result.error || "Vérifiez la configuration SMTP (SMTP_USER / SMTP_PASS).", type: "error" });
      }
    } catch (err: any) {
      console.error(err);
      setPopupMsg({ title: "Erreur inattendue", desc: "Une erreur est survenue lors de l'envoi de la relance.", type: "error" });
    } finally {
      setIsSendingReminder(false);
    }
  };

  const executeDeleteStudent = async () => {
    if (!selectedStudentId) return;
    setIsDeletingStudent(true);
    try {
      const result = await deleteStudentAction(selectedStudentId);
      if (result.success) {
        setStudents(students.filter(s => s.id !== selectedStudentId));
        setSelectedStudentId(null);
        setShowDeleteConfirm(false);
        setPopupMsg({ title: "Élève supprimé", desc: "L'élève a été définitivement supprimé du système.", type: "success" });
      } else {
        setShowDeleteConfirm(false);
        setPopupMsg({ title: "Erreur de suppression", desc: result.error || "Impossible de supprimer cet élève.", type: "error" });
      }
    } catch (err: any) {
      console.error(err);
      setShowDeleteConfirm(false);
      setPopupMsg({ title: "Erreur", desc: "Une erreur est survenue.", type: "error" });
    } finally {
      setIsDeletingStudent(false);
    }
  };

  const handleDeleteStudent = () => {
    setShowDeleteConfirm(true);
  };

  const handleUpdateScolarite = async () => {
    if (!selectedStudentId || !targetClassId) return;
    const selectedClassObj = classes.find((c) => c.id === targetClassId);
    const isEnseignant = isFormationEnseignante({
      title: selectedClassObj?.formationTitle,
      name: selectedClassObj?.name,
    });
    if (isEnseignant && (customExpectedAmount === "" || Number(customExpectedAmount) <= 0)) {
      alert("Pour une formation enseignant, saisissez le montant dû (tarif sur devis).");
      return;
    }
    setIsSubmitting(true);
    try {
      const result = await assignStudentToClassAction(
        selectedStudentId, 
        targetClassId, 
        customExpectedAmount === "" ? undefined : Number(customExpectedAmount),
        scolariteInscriptionId || undefined,
      );
      if (result.success) {
        setShowScolariteModal(false);
        setCustomExpectedAmount("");
        setScolariteInscriptionId(null);
        setScolariteFormationId(null);
        await fetchStudents();
        if (selectedStudentId) await fetchStudentPayments(selectedStudentId);
      } else {
        alert((result as any).error || "Impossible de mettre à jour la scolarité.");
      }
    } catch (err) {
      console.error(err);
      alert("Erreur système.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const fetchChatHistory = async (studentId: string) => {
    setChatLoading(true);
    try {
      const res = await fetch(`/api/messages?type=chat&clerkId=${studentId}`);
      if (res.ok) {
        const data = await res.json();
        setChatHistory(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error("Erreur chargement chat:", err);
    } finally {
      setChatLoading(false);
    }
  };

  const openChat = (student: StudentDetail) => {
    setSelectedStudentId(student.id);
    setMessageContent("");
    setMessageSent(false);
    setChatHistory([]);
    setShowMessageModal(true);
    fetchChatHistory(student.id);
  };

  const handleSendMessageToStudent = async () => {
    if (!selectedStudent || !messageContent.trim()) return;
    setMessageSending(true);
    const content = messageContent.trim();
    setMessageContent("");
    // Affichage optimiste immédiat
    const optimistic = { id: `tmp-${Date.now()}`, sender_id: 'admin_system', receiver_id: selectedStudent.id, content, created_at: new Date().toISOString(), type: 'private' };
    setChatHistory(prev => [...prev, optimistic]);
    try {
      const res = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender_id: 'admin_system',
          receiver_id: selectedStudent.id,
          content,
          type: 'private',
        }),
      });
      if (res.ok) {
        // Rafraîchir le vrai historique
        fetchChatHistory(selectedStudent.id);
      } else {
        setChatHistory(prev => prev.filter(m => m.id !== optimistic.id));
      }
    } catch (err) {
      console.error("Erreur envoi:", err);
      setChatHistory(prev => prev.filter(m => m.id !== optimistic.id));
    } finally {
      setMessageSending(false);
    }
  };

  const resetForm = () => {
    setFormData({
      first_name: "",
      last_name: "",
      email: "",
      phone: "",
      address: "",
      payment_status: "en_attente",
      payment_method: "virement",
      amount_paid: ""
    });
  };

  const openEditModal = () => {
    const s = students.find(x => x.id === selectedStudentId);
    if (!s) return;
    const names = s.name.split(' ');
    const hasPaid = payments.some(p => p.status === 'paid' || p.status === 'payé');
    setFormData({
      first_name: names[0] || "",
      last_name: names.slice(1).join(' ') || "",
      email: s.email,
      phone: s.phone,
      address: s.address,
      payment_status: hasPaid ? 'a_jour' : 'en_attente',
      payment_method: "liquide",
      amount_paid: "",
      _original_payment_status: hasPaid ? 'a_jour' : 'en_attente'
    } as any);
    setShowEditModal(true);
  };

  const openScolariteModal = async (opts?: {
    inscriptionId?: string | null;
    formationId?: string | null;
    classId?: string | null;
  }) => {
    setScolariteInscriptionId(opts?.inscriptionId || null);
    setScolariteFormationId(opts?.formationId || null);
    setTargetClassId(opts?.classId || "");
    setClassSearchQuery("");
    setShowScolariteModal(true);
    try {
      const res = await fetchClassesAction();
      if (res.success) setClasses(res.data || []);
    } catch (err) {
      console.error(err);
    }
  };

  const filteredStudents = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return students.filter((s) => {
      const matchesSearch =
        s.name.toLowerCase().includes(query) ||
        s.email.toLowerCase().includes(query) ||
        s.enrolledClass.toLowerCase().includes(query);
      return matchesSearch && matchesCourseModalityFilter(studentModalities(s), typeFilter);
    });
  }, [students, searchQuery, typeFilter]);

  const modalityCounts = useMemo(() => {
    const query = searchQuery.toLowerCase();
    const searched = students.filter((s) =>
      s.name.toLowerCase().includes(query) ||
      s.email.toLowerCase().includes(query) ||
      s.enrolledClass.toLowerCase().includes(query)
    );
    return {
      tous: searched.length,
      presentiel: searched.filter((s) => matchesCourseModalityFilter(studentModalities(s), "presentiel")).length,
      distanciel: searched.filter((s) => matchesCourseModalityFilter(studentModalities(s), "distanciel")).length,
    };
  }, [students, searchQuery]);

  useEffect(() => {
    setVisibleCount(50);
  }, [searchQuery, typeFilter, selectedYear]);

  const visibleStudents = useMemo(() => filteredStudents.slice(0, visibleCount), [filteredStudents, visibleCount]);

  const handleExportCSV = async (type: 'distanciel' | 'presentiel') => {
    setIsExporting(type);
    try {
      const { exportAllStudentsDataAction } = await import("@/app/actions/students");
      const result = await exportAllStudentsDataAction();
      if (result.success && result.data) {
        const headers = ["ID", "Prénom", "Nom", "Email", "Téléphone", "Statut", "Rôle", "Formations", "Total Payé (€)", "ID Paiements Stripe", "Date d'inscription"];
        
        const filteredData = result.data.filter((s: any) => {
          if (!s.inscriptions || !Array.isArray(s.inscriptions)) return false;
          return s.inscriptions.some((i: any) => i.formations?.type === type);
        });

        const rows = filteredData.map((s: any) => {
          const formations = Array.isArray(s.inscriptions) ? s.inscriptions.map((i: any) => i.formations?.title).filter(Boolean).join(" | ") : "";
          const pickedPayments = pickBillingPayments(
            Array.isArray(s.paiements) ? s.paiements : [],
            () => ({ firstName: s.first_name, lastName: s.last_name, email: s.email }),
          );
          const totalPaid = sumSucceededBillingPayments(pickedPayments);
          const stripeIds = pickedPayments.map((p: any) => p.stripe_session_id).filter(Boolean).join(" | ");
          const dateStr = s.created_at ? new Date(s.created_at).toLocaleDateString('fr-FR') : "";

          return [
            s.id,
            s.first_name || "",
            s.last_name || "",
            s.email || "",
            s.phone || "",
            s.status || "",
            s.role || "",
            formations,
            totalPaid,
            stripeIds,
            dateStr
          ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(",");
        });

        const csvContent = "\uFEFF" + headers.join(",") + "\n" + rows.join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `export_etudiants_${type}_${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        setPopupMsg({ title: "Erreur", desc: "Impossible de récupérer les données pour l'export.", type: "error" });
      }
    } catch (err) {
      console.error(err);
      setPopupMsg({ title: "Erreur", desc: "Une erreur est survenue lors de l'export.", type: "error" });
    } finally {
      setIsExporting(null);
    }
  };

  const selectedStudent = useMemo(() => students.find(s => s.id === selectedStudentId), [students, selectedStudentId]);

  const getBaseEmail = (email: string) => {
    if (!email) return "";
    const parts = email.split('@');
    if (parts.length !== 2) return email;
    const username = parts[0].split('+')[0];
    return `${username}@${parts[1]}`.toLowerCase();
  };

  const formatEur = (n: number) =>
    new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n);

  const familyMembers = useMemo(() => {
    if (!selectedStudent) return [];
    const baseEmail = getBaseEmail(selectedStudent.email);
    return students.filter(s =>
      s.id !== selectedStudent.id &&
      getBaseEmail(s.email) === baseEmail &&
      selectedStudent.phone &&
      s.phone &&
      selectedStudent.phone !== "Non renseigné" &&
      s.phone !== "Non renseigné" &&
      selectedStudent.phone === s.phone
    );
  }, [selectedStudent, students]);

  return (
    <div className="h-screen bg-[#F8FAFC] flex overflow-hidden">
      <AdminSidebar />

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Header */}
        <header className="h-20 bg-white border-b border-gray-100 flex items-center justify-between px-6 md:px-8 shrink-0 z-10 sticky top-0">
          <div className="flex items-center gap-4">
            <div className="w-10 lg:hidden" /> {/* Spacer for menu button */}
            <h1 className="text-xl md:text-2xl ishes-heading text-ishes-blue truncate">Base Étudiants</h1>
            <span className="hidden sm:inline-block px-3 py-1 bg-ishes-blue/5 text-ishes-blue text-[10px] font-black rounded-full border border-ishes-blue/10">
              {filteredStudents.length} INSCRITS
            </span>
          </div>
          <div className="flex items-center gap-3 md:gap-6">
            <Button 
              variant="outline" 
              className="gap-2 text-xs h-9 bg-white shadow-sm border-gray-200"
              onClick={() => handleExportCSV('distanciel')}
              disabled={isExporting !== null}
            >
              {isExporting === 'distanciel' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">Export Distanciel</span>
            </Button>
            <Button 
              variant="outline" 
              className="gap-2 text-xs h-9 bg-white shadow-sm border-gray-200"
              onClick={() => handleExportCSV('presentiel')}
              disabled={isExporting !== null}
            >
              {isExporting === 'presentiel' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">Export Présentiel</span>
            </Button>
            <UserButton
              appearance={{
                elements: {
                  userButtonAvatarBox: "w-9 h-9 md:w-10 md:h-10 border-2 border-ishes-blue p-[2px]"
                }
              }}
            />
          </div>
        </header>

        {/* Dashboard Content - 2 Column Layout with Loading State */}
        <div className="flex-1 overflow-hidden flex relative">
          {loading && (
            <div className="absolute inset-0 bg-white/60 backdrop-blur-sm z-50 flex flex-col items-center justify-center">
              <Loader2 className="w-10 h-10 text-ishes-blue animate-spin mb-4" />
              <p className="ishes-label animate-pulse">Chargement...</p>
            </div>
          )}

          {/* Left Pane - Students List */}
          <div className={cn(
            "w-full lg:w-[400px] bg-white border-r border-gray-50 flex flex-col shrink-0 relative z-0 transition-all duration-300",
            selectedStudentId && "hidden lg:flex"
          )}>
            <div className="p-4 border-b border-gray-50 bg-white/50 backdrop-blur-md sticky top-0 z-10">
              <div className="relative">
                <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={searchQuery || ""}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher..."
                  className="w-full bg-gray-50 border border-gray-50 rounded-full pl-12 pr-6 py-3 text-sm focus:outline-none focus:ring-4 focus:ring-ishes-blue/5 shadow-sm transition-all font-medium"
                />
              </div>
              <div className="mt-3">
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="w-full bg-white border border-gray-200 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ishes-blue/50 focus:border-ishes-blue font-semibold text-gray-700"
                >
                  <option value={currentAcademicYear}>Année Scolaire {currentAcademicYear}</option>
                  <option value={nextAcademicYear}>Année Scolaire {nextAcademicYear}</option>
                </select>
              </div>
              <div className="mt-3">
                <ModalityFilter
                  compact
                  value={typeFilter}
                  onChange={setTypeFilter}
                  counts={modalityCounts}
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar">
              {filteredStudents.length > 0 ? (
                <>
                  {visibleStudents.map((student) => (
                    <button
                      key={student.id}
                      onClick={() => setSelectedStudentId(student.id)}
                      className={`w-full text-left p-4 rounded-3xl transition-all border block mb-2 
                        ${selectedStudentId === student.id
                          ? (student.classType === 'presentiel' ? "bg-orange-50 text-ishes-dark shadow-lg shadow-orange-500/5 border-orange-200 ring-1 ring-orange-500/10" : "bg-blue-50 text-ishes-dark shadow-lg shadow-blue-500/5 border-blue-200 ring-1 ring-blue-500/10")
                          : (student.classType === 'presentiel' ? "bg-orange-50/30 border-orange-100 hover:border-orange-200 hover:bg-orange-50/50 hover:shadow-md hover:shadow-orange-500/5" : "bg-blue-50/30 border-blue-100 hover:border-blue-200 hover:bg-blue-50/50 hover:shadow-md hover:shadow-blue-500/5")
                        }`}
                    >
                      <div className="flex items-center gap-4">
                        <div className={`w-12 h-12 rounded-2xl flex flex-shrink-0 items-center justify-center font-black text-sm shadow-sm
                          ${selectedStudentId === student.id ? 'bg-ishes-dark text-white' : 'bg-ishes-dark/10 text-ishes-dark'}
                        `}>
                          {student.avatar}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between mb-0.5 gap-2">
                            <h3 className="ishes-heading text-sm truncate text-ishes-blue flex items-center gap-1.5 min-w-0">
                              {student.name.replace(/\s+/g, " ").trim()}
                              {student.hasConnected ? (
                                <div className="w-1.5 h-1.5 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.5)]" title="Connecté à l'espace" />
                              ) : (
                                <div className="w-1.5 h-1.5 rounded-full bg-gray-300" title="Jamais connecté" />
                              )}
                            </h3>
                            <div className="flex items-center gap-1 shrink-0">
                              {(student.status === "en_attente") && <div className="w-2 h-2 rounded-full bg-yellow-500 shadow-lg shadow-yellow-500/20" />}
                              {(student.status === "actif" || student.status === "valide") && <div className="w-2 h-2 rounded-full bg-ishes-blue shadow-lg shadow-ishes-blue/20" />}
                            </div>
                          </div>
                          <p className="text-[10px] font-medium tracking-wider truncate mb-1 opacity-65 uppercase text-ishes-dark">{student.email}</p>
                          <div className="flex items-center gap-2">
                            <div className="flex flex-col gap-1 w-full overflow-hidden">
                              <span className={`ishes-label text-[8px] px-2 py-0.5 rounded-md truncate ${selectedStudentId === student.id ? 'bg-ishes-dark/10 text-ishes-dark' : 'bg-gray-50 text-gray-400'}`}>
                                {student.enrolledClass || "Non assigné"}
                              </span>
                              {student.exactClassName && student.exactClassName !== student.enrolledClass && (
                                <span className={`text-[9px] font-bold truncate ${selectedStudentId === student.id ? 'text-ishes-blue' : 'text-gray-500'}`}>
                                  ↳ {student.exactClassName}
                                </span>
                              )}
                            </div>
                            {student.paymentStatus === 'en_retard' && (
                              <span className="ishes-label text-[8px] px-2 py-0.5 rounded-md bg-red-50 text-red-500 font-bold border border-red-100 shrink-0">
                                IMPAYÉ
                              </span>
                            )}
                            {student.paymentStatus === 'partiel' && (
                              <span className="ishes-label text-[8px] px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 font-bold border border-amber-100 shrink-0">
                                PARTIEL
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  ))}
                  {visibleCount < filteredStudents.length && (
                    <div className="pt-2 pb-6">
                      <Button
                        variant="ishes-outline"
                        className="w-full h-10 rounded-2xl text-[10px]"
                        onClick={() => setVisibleCount(v => v + 50)}
                      >
                        Afficher plus d'étudiants ({filteredStudents.length - visibleCount} restants)
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center py-10 px-4">
                  <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-4">
                    <Search className="w-8 h-8 text-gray-300" />
                  </div>
                  <p className="font-bold text-gray-600">Aucun étudiant trouvé</p>
                  <p className="text-xs text-gray-400 mt-1">Modifiez vos critères de recherche</p>
                </div>
              )}
            </div>
          </div>

          {/* Right Pane - Profile Detail */}
          <div className={cn(
            "flex-1 bg-gray-50/50 flex flex-col p-4 md:p-6 overflow-hidden relative transition-all duration-300",
            !selectedStudentId && "hidden lg:flex"
          )}>
            {selectedStudent ? (
              <div className="h-full bg-white rounded-3xl shadow-sm border border-gray-200 overflow-y-auto flex flex-col relative custom-scrollbar">
                
                {/* Mobile Back Button */}
                <button 
                  onClick={() => setSelectedStudentId(null)}
                  className="lg:hidden absolute top-4 left-4 z-20 w-10 h-10 bg-white/80 backdrop-blur-md rounded-full shadow-sm flex items-center justify-center border border-gray-200/50 hover:bg-gray-50 text-ishes-blue"
                >
                  <ChevronRight className="w-5 h-5 rotate-180" />
                </button>

                {/* Profile Cover & Header */}
                <div className="h-24 bg-white border-b border-gray-50 relative rounded-t-[2.5rem] overflow-hidden shrink-0">
                  <div className="absolute inset-0 bg-gradient-to-r from-ishes-blue/10 to-transparent"></div>
                </div>

                <div className="px-6 md:px-8 pb-8 flex-1">
                  {/* Identity Header */}
                  <div className="flex flex-col xl:flex-row xl:items-end justify-between -mt-16 md:-mt-20 mb-10 md:mb-12 gap-6 relative z-10">
                    <div className="flex items-end gap-4 md:gap-6 flex-1 min-w-0">
                      <div className="w-24 h-24 md:w-28 md:h-28 rounded-[1.5rem] md:rounded-[2rem] bg-white p-1 md:p-1.5 shadow-xl shadow-black/5 border border-gray-100 shrink-0">
                        <div className="w-full h-full bg-gray-50 border border-gray-100 rounded-[1.3rem] md:rounded-[1.8rem] flex items-center justify-center text-2xl md:text-3xl font-black text-ishes-dark">
                          {selectedStudent.avatar}
                        </div>
                      </div>
                      <div className="pb-1 md:pb-2 min-w-0 flex-1">
                        <span className="text-[8px] md:text-[10px] font-black uppercase tracking-[0.3em] text-ishes-dark/70 mb-1 md:mb-2 block">Documentation Élève</span>
                        <h2 className="text-2xl md:text-3xl font-black text-ishes-blue tracking-normal leading-snug flex flex-wrap gap-x-2 gap-y-1">
                          {selectedStudent.firstName ? (
                            <span className="whitespace-nowrap">{selectedStudent.firstName}</span>
                          ) : null}
                          {selectedStudent.lastName ? (
                            <span className="whitespace-nowrap">{selectedStudent.lastName}</span>
                          ) : null}
                          {!selectedStudent.firstName && !selectedStudent.lastName ? selectedStudent.name : null}
                        </h2>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          {selectedStudent.hasConnected ? (
                            <span className="bg-green-100 text-green-700 text-[9px] font-bold px-2 py-0.5 rounded-full border border-green-200 shrink-0">Connecté</span>
                          ) : (
                            <span className="bg-gray-100 text-gray-500 text-[9px] font-bold px-2 py-0.5 rounded-full border border-gray-200 shrink-0">Jamais connecté</span>
                          )}
                        </div>
                        <p className="text-[8px] md:text-[10px] font-black tracking-widest text-ishes-blue mt-2 md:mt-3 uppercase">Inscrit le {selectedStudent.dateJoined}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-end gap-2 md:gap-3 pb-1 md:pb-2 shrink-0 w-full xl:w-auto mt-4 xl:mt-0">
                      <Button variant="outline" size="sm" className="w-full sm:w-auto h-10 md:h-11 text-red-500 border-red-200 hover:bg-red-50 hover:text-red-600 text-[10px] md:text-xs" onClick={handleDeleteStudent} disabled={isDeletingStudent}>
                        {isDeletingStudent ? <Loader2 className="w-4 h-4 mr-1 md:mr-2 animate-spin" /> : <Trash2 className="w-4 h-4 mr-1 md:mr-2" />} Désinscrire
                      </Button>
                      <Button variant="ishes-outline" size="sm" className="w-full sm:w-auto h-10 md:h-11 text-[10px] md:text-xs" onClick={openEditModal}>
                        MODIFIER
                      </Button>
                      <Button variant="outline" size="sm" className="w-full sm:w-auto h-10 md:h-11 text-amber-600 border-amber-200 hover:bg-amber-50 hover:text-amber-700 text-[10px] md:text-xs" onClick={handleSendPaymentReminder} disabled={isSendingReminder}>
                        {isSendingReminder ? <Loader2 className="w-4 h-4 mr-1 md:mr-2 animate-spin" /> : <AlertCircle className="w-4 h-4 mr-1 md:mr-2" />} Relance accès
                      </Button>
                      <Button variant="ishes-outline" size="sm" className="w-full sm:w-auto h-10 md:h-11 shadow-black/5 text-[10px] md:text-xs" onClick={() => openChat(selectedStudent)}>
                        <Mail className="w-4 h-4 mr-1 md:mr-2" /> Message
                      </Button>
                    </div>
                  </div>

                  {/* Information Grid */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 md:gap-12">

                    {/* Contact Info Card */}
                    <div className="flex flex-col">
                      <div className="flex items-center gap-3 mb-6 md:mb-8">
                        <div className="w-1 h-4 bg-ishes-blue rounded-full"></div>
                        <h3 className="text-[10px] md:text-[11px] font-black uppercase tracking-[0.2em] text-ishes-blue">Coordonnées</h3>
                      </div>
                      <div className="space-y-4 md:space-y-6">
                        {familyMembers.length > 0 && (
                          <div className="flex flex-col p-4 bg-gray-50 border border-gray-100 rounded-2xl mb-2">
                            <span className="text-[8px] md:text-[9px] font-black text-gray-500 uppercase tracking-widest mb-1">Membres de la Famille</span>
                            <div className="space-y-1">
                              {familyMembers.map((m) => (
                                <div key={m.id} className="text-xs font-bold text-ishes-dark flex items-center justify-between">
                                  <span>{m.name}</span>
                                  <span className="text-[9px] font-normal text-gray-400 ">({m.enrolledClass})</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="flex items-center justify-between group">
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="ishes-label text-[8px] md:text-[9px] opacity-40 mb-1">Email Personnel</span>
                            <span className="ishes-heading text-base md:text-lg text-ishes-dark truncate block" title={selectedStudent.email}>
                              {selectedStudent.email}
                            </span>
                          </div>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            className="ishes-label text-[9px] md:text-[10px] hover:bg-ishes-blue/5 text-ishes-blue shrink-0 ml-2" 
                            onClick={openEditModal}
                          >
                            MODIFIER
                          </Button>
                        </div>
                        <div className="flex items-center justify-between group">
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="ishes-label text-[8px] md:text-[9px] opacity-40 mb-1">Téléphone</span>
                            <span className="ishes-heading text-base md:text-lg text-ishes-dark block">
                              {selectedStudent.phone}
                            </span>
                          </div>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            className="ishes-label text-[9px] md:text-[10px] hover:bg-ishes-blue/5 text-ishes-blue shrink-0 ml-2" 
                            onClick={openEditModal}
                          >
                            MODIFIER
                          </Button>
                        </div>
                        <div className="flex flex-col">
                          <span className="ishes-label text-[8px] md:text-[9px] opacity-40 mb-1">Adresse de résidence</span>
                          <span className="ishes-heading text-xs md:text-sm text-ishes-dark leading-relaxed">{selectedStudent.address.toUpperCase()}</span>
                        </div>
                      </div>
                    </div>

                    {/* Scolarité Info Card */}
                    <div className="flex flex-col mt-4 lg:mt-0">
                      <div className="flex items-center gap-3 mb-6 md:mb-8">
                        <div className="w-1 h-4 bg-gray-300 rounded-full"></div>
                        <h3 className="text-[10px] md:text-[11px] font-black uppercase tracking-[0.2em] text-ishes-blue">Scolarité</h3>
                      </div>
                      <div className="space-y-4 md:space-y-6">
                        <div className="flex flex-col gap-3 w-full">
                          <span className="ishes-label text-[8px] md:text-[9px] opacity-40">Formation Actuelle</span>
                          {selectedStudent.activeFormations && selectedStudent.activeFormations.length > 0 ? (
                            <div className="flex flex-col gap-2 w-full">
                              {selectedStudent.activeFormations.map((formation, idx) => (
                                <div key={formation.id || idx} className="flex items-center justify-between gap-3 w-full rounded-xl border border-gray-100 px-3 py-2.5">
                                  <div className="flex flex-col min-w-0 flex-1">
                                    {formation.classId ? (
                                      <Link
                                        href={`/app/admin/classes?classId=${formation.classId}&studentId=${selectedStudent.id}`}
                                        className="ishes-heading text-sm md:text-base text-ishes-blue hover:underline flex items-center gap-1.5 font-bold group/link"
                                      >
                                        <span className="truncate">{formation.enrolledClass}</span>
                                        <ExternalLink className="w-3.5 h-3.5 opacity-50 group-hover/link:opacity-100 transition-opacity shrink-0" />
                                      </Link>
                                    ) : (
                                      <span className="ishes-heading text-sm md:text-base text-gray-400 truncate">{formation.enrolledClass}</span>
                                    )}
                                    {formation.exactClassName && formation.exactClassName !== formation.enrolledClass && (
                                      <span className="text-xs font-semibold text-gray-500 mt-0.5 truncate">
                                        Classe : {formation.exactClassName}
                                      </span>
                                    )}
                                  </div>
                                  <Button
                                    variant="ishes-outline"
                                    size="sm"
                                    className="h-8 px-3 text-[10px] shrink-0 whitespace-nowrap"
                                    onClick={() => openScolariteModal({
                                      inscriptionId: formation.id,
                                      formationId: formation.formationId,
                                      classId: formation.classId,
                                    })}
                                  >
                                    Modifier
                                  </Button>
                                </div>
                              ))}
                            </div>
                          ) : selectedStudent.classId ? (
                            <div className="flex items-center justify-between gap-3 w-full rounded-xl border border-gray-100 px-3 py-2.5">
                              <div className="flex flex-col min-w-0 flex-1">
                                <Link
                                  href={`/app/admin/classes?classId=${selectedStudent.classId}&studentId=${selectedStudent.id}`}
                                  className="ishes-heading text-sm md:text-base text-ishes-blue hover:underline flex items-center gap-1.5 font-bold"
                                >
                                  <span className="truncate">{selectedStudent.enrolledClass}</span>
                                  <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-50" />
                                </Link>
                                {selectedStudent.exactClassName && selectedStudent.exactClassName !== selectedStudent.enrolledClass && (
                                  <span className="text-xs font-semibold text-gray-500 mt-0.5 truncate">
                                    Classe : {selectedStudent.exactClassName}
                                  </span>
                                )}
                              </div>
                              <Button
                                variant="ishes-outline"
                                size="sm"
                                className="h-8 px-3 text-[10px] shrink-0 whitespace-nowrap"
                                onClick={() => openScolariteModal({ classId: selectedStudent.classId })}
                              >
                                Modifier
                              </Button>
                            </div>
                          ) : (
                            <span className="ishes-heading text-base md:text-lg text-gray-400">{selectedStudent.enrolledClass}</span>
                          )}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="ishes-label text-[9px] md:text-[10px] hover:bg-ishes-blue/5 text-ishes-blue self-start -mt-1"
                          onClick={() => openScolariteModal()}
                        >
                          + AJOUTER UNE FORMATION
                        </Button>

                        <div className="grid grid-cols-2 gap-4">
                          <div className="flex flex-col">
                            <span className="ishes-label text-[8px] md:text-[9px] opacity-40 mb-1">Dernier Règlement</span>
                            <span className="ishes-heading text-xs md:text-sm text-ishes-dark">{selectedStudent.lastPayment}</span>
                          </div>
                          <div className="flex flex-col">
                            <span className="ishes-label text-[8px] md:text-[9px] opacity-40 mb-1">Statut Financier</span>
                            {(() => {
                              const needsTariff = (billingData.inscriptions || []).some(
                                (ins: any) => ins.studentId === selectedStudentId && ins.needsManualTariff,
                              );
                              const label = needsTariff
                                ? 'À TARIFER'
                                : billingData.resteAPayer <= 0.01 && billingData.totalExpected > 0
                                  ? 'À JOUR'
                                  : billingData.totalPaid > 0.01
                                    ? 'PARTIEL'
                                    : selectedStudent.paymentStatus === 'a_jour'
                                      ? 'À JOUR'
                                      : selectedStudent.paymentStatus === 'partiel'
                                        ? 'PARTIEL'
                                        : 'IMPAYÉ';
                              const ok = label === 'À JOUR';
                              const warn = label === 'PARTIEL' || label === 'À TARIFER';
                              return (
                                <span className={`ishes-label text-[9px] md:text-[10px] mt-1 ${ok ? 'text-ishes-blue' : warn ? 'text-amber-600' : 'text-red-500'}`}>
                                  {label}
                                </span>
                              );
                            })()}
                          </div>
                        </div>
                      </div>
                    </div>

                  </div>

                  {/* Fratrie / Membres de la famille */}
                  {familyMembers.length > 0 && (
                    <div className="mt-8">
                      <div className="flex items-center gap-3 mb-6">
                        <div className="w-1 h-4 bg-purple-500 rounded-full"></div>
                        <h3 className="text-[10px] md:text-[11px] font-black uppercase tracking-[0.2em] text-purple-600 flex items-center gap-2">
                          <Users className="w-4 h-4" /> Membres de la famille ({familyMembers.length})
                        </h3>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {familyMembers.map((member) => (
                          <div
                            key={member.id}
                            onClick={() => setSelectedStudentId(member.id)}
                            className="bg-purple-50 border border-purple-100 rounded-2xl p-4 flex items-center gap-4 cursor-pointer hover:bg-purple-100 transition-colors"
                          >
                            <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center font-black text-purple-700 shadow-sm border border-purple-100 shrink-0">
                              {member.avatar}
                            </div>
                            <div className="flex-1 min-w-0">
                              <h4 className="font-bold text-ishes-blue text-sm truncate">{member.name}</h4>
                              <p className="text-[10px] text-gray-500 truncate">{member.enrolledClass}</p>
                            </div>
                            <ChevronRight className="w-4 h-4 text-purple-300" />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Facturation & Règlements */}
                  <div className="mt-12 md:mt-16 pt-8 md:pt-12 border-t border-gray-100">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
                      <div className="flex items-center gap-3">
                        <div className="w-1 h-4 bg-ishes-blue rounded-full"></div>
                        <h3 className="text-[10px] md:text-[11px] font-black uppercase tracking-[0.2em] text-ishes-blue flex items-center gap-2">
                          <CreditCard className="w-4 h-4" /> Facturation & Historique des règlements
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={handleRefreshStudentPayments}
                        disabled={refreshingStripe}
                        title="Vérifier chez Stripe si un paiement a été effectué et mettre le dossier à jour"
                        className="inline-flex items-center gap-2 rounded-xl border border-ishes-blue/20 bg-white px-3 py-2 text-[10px] font-black uppercase tracking-wider text-ishes-blue hover:bg-ishes-blue hover:text-white transition-colors disabled:opacity-60 disabled:cursor-wait"
                      >
                        <RefreshCw className={cn("w-3.5 h-3.5", refreshingStripe && "animate-spin")} />
                        {refreshingStripe ? "Vérification…" : "Actualiser les paiements"}
                      </button>
                    </div>
                    {refreshStripeMsg && (
                      <p
                        role="status"
                        className={cn(
                          "mb-6 rounded-xl px-4 py-2.5 text-[12px] font-bold",
                          refreshStripeMsg.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600",
                        )}
                      >
                        {refreshStripeMsg.text}
                      </p>
                    )}

                    {/* Bloc enseignant placé en tête de facturation pour ne pas le manquer */}
                    {!loadingPayments && (billingData.inscriptions || []).some((ins: any) =>
                      ins.studentId === selectedStudentId && ins.isFormationEnseignant && ins.needsManualTariff
                    ) && (
                      <div className="mb-6 rounded-2xl border-2 border-amber-400 bg-amber-100 px-4 py-3 text-[12px] font-bold text-amber-950">
                        Formation enseignant sans tarif : saisissez le montant total dû dans le cadre orange ci-dessous, puis les acomptes au fur et à mesure.
                      </div>
                    )}

                    {!loadingPayments && (
                      <div className="mb-8 space-y-6">
                        <div>
                          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-ishes-blue mb-3 px-1">
                            Cet élève
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div className="bg-gray-50 border border-gray-100 rounded-2xl p-4 flex flex-col justify-center items-center text-center">
                              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Coût</span>
                              <span className="text-xl font-black text-ishes-dark">{formatEur(billingData.totalExpected)}</span>
                            </div>
                            <div className="bg-ishes-blue/[0.05] border border-ishes-blue/20 rounded-2xl p-4 flex flex-col justify-center items-center text-center">
                              <span className="text-[10px] font-black text-ishes-blue uppercase tracking-widest mb-1">Déjà payé</span>
                              <span className="text-xl font-black text-ishes-blue">{formatEur(billingData.totalPaid)}</span>
                            </div>
                            <div className={`border rounded-2xl p-4 flex flex-col justify-center items-center text-center ${billingData.resteAPayer > 0 ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-100'}`}>
                              <span className={`text-[10px] font-black uppercase tracking-widest mb-1 ${billingData.resteAPayer > 0 ? 'text-red-500' : 'text-gray-400'}`}>Reste à payer</span>
                              <span className={`text-xl font-black ${billingData.resteAPayer > 0 ? 'text-red-600' : 'text-ishes-dark'}`}>{formatEur(billingData.resteAPayer)}</span>
                            </div>
                          </div>
                          {billingData.promoCode && (
                            <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[12px] font-bold text-emerald-800">
                              Code promo {billingData.promoCode}
                              {billingData.promoDiscountEuros != null && billingData.promoDiscountEuros > 0
                                ? ` · remise −${formatEur(billingData.promoDiscountEuros)} (déjà intégrée au coût ci-dessus)`
                                : ''}
                            </div>
                          )}
                        </div>
                        <div>
                          <p className="text-[10px] font-black uppercase tracking-[0.2em] text-purple-600 mb-3 px-1">
                            Famille · {billingData.familyMemberCount} profil{billingData.familyMemberCount > 1 ? 's' : ''} (même e-mail)
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div className="bg-purple-50/70 border border-purple-100 rounded-2xl p-4 flex flex-col justify-center items-center text-center">
                              <span className="text-[10px] font-black text-purple-400 uppercase tracking-widest mb-1">Coût cumulé</span>
                              <span className="text-xl font-black text-ishes-dark">{formatEur(billingData.familyTotalExpected)}</span>
                            </div>
                            <div className="bg-purple-50/70 border border-purple-100 rounded-2xl p-4 flex flex-col justify-center items-center text-center">
                              <span className="text-[10px] font-black text-purple-500 uppercase tracking-widest mb-1">Déjà payé</span>
                              <span className="text-xl font-black text-purple-700">{formatEur(billingData.familyTotalPaid)}</span>
                            </div>
                            <div className={`border rounded-2xl p-4 flex flex-col justify-center items-center text-center ${billingData.familyResteAPayer > 0 ? 'bg-red-50 border-red-200' : 'bg-purple-50/70 border-purple-100'}`}>
                              <span className={`text-[10px] font-black uppercase tracking-widest mb-1 ${billingData.familyResteAPayer > 0 ? 'text-red-500' : 'text-purple-400'}`}>Reste famille</span>
                              <span className={`text-xl font-black ${billingData.familyResteAPayer > 0 ? 'text-red-600' : 'text-ishes-dark'}`}>{formatEur(billingData.familyResteAPayer)}</span>
                            </div>
                          </div>
                          {billingData.familyMemberCount <= 1 && (
                            <p className="text-[11px] text-gray-500 font-medium px-1 mt-2">
                              Aucun autre élève n’est lié à cet e-mail : le cumul famille est identique à cet élève.
                            </p>
                          )}
                        </div>
                        {payments.some((p: any) => isTestStripePayment(p)) && (
                          <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-4 py-2.5 font-medium">
                            Des paiements Stripe en mode test (<span className="font-bold">cs_test_…</span>) sont visibles ci-dessous mais exclus du solde — ce n’est pas de l’argent réel.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Formation enseignant UNIQUEMENT : dette manuelle + acomptes partiels */}
                    {!loadingPayments && (billingData.inscriptions || []).some((ins: any) =>
                      ins.studentId === selectedStudentId && ins.isFormationEnseignant
                    ) && (
                      <div className="mb-8 space-y-4">
                        {(billingData.inscriptions || [])
                          .filter((ins: any) => ins.studentId === selectedStudentId && ins.isFormationEnseignant)
                          .map((ins: any) => {
                            const draft = enseignantDebtDrafts[ins.id] ?? (ins.rawExpectedAmount != null ? String(ins.rawExpectedAmount) : "");
                            const paidForStudent = billingData.totalPaid;
                            const due = Number(ins.expectedAmount) || 0;
                            const reste = Math.max(0, due - paidForStudent);
                            const canRecordPartial = !ins.needsManualTariff && due > 0 && reste > 0;
                            return (
                              <div key={ins.id} className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-5 shadow-sm space-y-5">
                                <div>
                                  <h4 className="text-[10px] font-black uppercase tracking-widest text-amber-800 mb-1">
                                    Formation enseignant · saisie manuelle
                                  </h4>
                                  <p className="text-sm font-black text-ishes-dark">{ins.formationTitle}</p>
                                  <p className="text-[11px] text-amber-900/70 font-medium mt-1">
                                    1) Indiquez le montant total dû (devis). 2) À chaque règlement, saisissez l&apos;acompte : le déjà payé et le reste se mettent à jour jusqu&apos;à 0 €.
                                  </p>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                  <div className="bg-white border border-amber-100 rounded-xl p-3 text-center">
                                    <div className="text-[9px] font-black uppercase tracking-widest text-gray-400">Montant dû</div>
                                    <div className="text-lg font-black text-ishes-dark">
                                      {ins.needsManualTariff ? "—" : formatEur(due)}
                                    </div>
                                  </div>
                                  <div className="bg-white border border-amber-100 rounded-xl p-3 text-center">
                                    <div className="text-[9px] font-black uppercase tracking-widest text-ishes-blue">Déjà payé</div>
                                    <div className="text-lg font-black text-ishes-blue">{formatEur(paidForStudent)}</div>
                                  </div>
                                  <div className={`border rounded-xl p-3 text-center ${reste > 0 || ins.needsManualTariff ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'}`}>
                                    <div className={`text-[9px] font-black uppercase tracking-widest ${reste > 0 || ins.needsManualTariff ? 'text-red-500' : 'text-emerald-600'}`}>Reste</div>
                                    <div className={`text-lg font-black ${reste > 0 || ins.needsManualTariff ? 'text-red-600' : 'text-emerald-700'}`}>
                                      {ins.needsManualTariff ? "À tarifer" : formatEur(reste)}
                                    </div>
                                  </div>
                                </div>
                                <div className="bg-white/80 border border-amber-200 rounded-xl p-4 space-y-3">
                                  <label className="text-[10px] font-black uppercase tracking-widest text-gray-600">
                                    {ins.needsManualTariff ? "① Montant total dû (€) *" : "Montant total dû (€)"}
                                  </label>
                                  <div className="flex flex-col sm:flex-row gap-3 items-end">
                                    <input
                                      type="number"
                                      min={1}
                                      step="0.01"
                                      placeholder="Ex: 1200"
                                      value={draft}
                                      onChange={(e) => setEnseignantDebtDrafts((prev) => ({ ...prev, [ins.id]: e.target.value }))}
                                      className="flex-1 w-full px-4 py-3 bg-white border border-amber-200 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                                    />
                                    <Button
                                      variant="ishes"
                                      disabled={savingEnseignantDebtId === ins.id || !draft || Number(draft) <= 0}
                                      onClick={() => handleSaveEnseignantDebt(ins.id)}
                                      className="w-full sm:w-auto h-[46px] rounded-xl font-black uppercase tracking-widest text-[10px] px-6"
                                    >
                                      {savingEnseignantDebtId === ins.id ? <Loader2 className="w-4 h-4 animate-spin" /> : (ins.needsManualTariff ? "Enregistrer la dette" : "Mettre à jour")}
                                    </Button>
                                  </div>
                                </div>
                                {canRecordPartial && (
                                  <div className="bg-white border border-ishes-blue/20 rounded-xl p-4 space-y-3">
                                    <h5 className="text-[10px] font-black uppercase tracking-widest text-ishes-blue">
                                      ② Saisir un acompte / règlement partiel
                                    </h5>
                                    <p className="text-[11px] text-gray-500 font-medium">
                                      Chaque paiement s&apos;ajoute au déjà payé. Reste max : {formatEur(reste)}.
                                    </p>
                                    <div className="flex flex-col sm:flex-row gap-3 items-end">
                                      <div className="flex-1 w-full space-y-2">
                                        <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Méthode</label>
                                        <select
                                          value={settleMethod}
                                          onChange={(e) => setSettleMethod(e.target.value)}
                                          className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                                        >
                                          <option value="liquide">Espèces / Liquide</option>
                                          <option value="virement">Virement bancaire</option>
                                          <option value="cheque">Chèque</option>
                                        </select>
                                      </div>
                                      <div className="flex-1 w-full space-y-2">
                                        <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Montant (€)</label>
                                        <input
                                          type="number"
                                          placeholder={`Ex: ${reste}`}
                                          value={settleAmount}
                                          onChange={(e) => setSettleAmount(e.target.value)}
                                          max={reste}
                                          className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                                        />
                                      </div>
                                      <Button
                                        variant="ishes"
                                        disabled={isSettling || !settleAmount || Number(settleAmount) <= 0 || Number(settleAmount) > reste + 0.009}
                                        onClick={handleManualSettle}
                                        className="w-full sm:w-auto h-[46px] rounded-xl font-black uppercase tracking-widest text-[10px] px-8"
                                      >
                                        {isSettling ? <Loader2 className="w-4 h-4 animate-spin" /> : "Valider l'acompte"}
                                      </Button>
                                    </div>
                                  </div>
                                )}
                                {ins.needsManualTariff && (
                                  <p className="text-[11px] font-bold text-amber-800 bg-amber-100/80 rounded-xl px-3 py-2">
                                    Enregistrez d&apos;abord le montant total dû pour pouvoir saisir les acomptes.
                                  </p>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}

                    {/* Élève soldé mais reste famille : la saisie se fait sur le membre concerné */}
                    {!loadingPayments && billingData.resteAPayer <= 0 && billingData.familyResteAPayer > 0.009 && (
                      <div className="mb-8 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] font-bold text-amber-900">
                        Cet élève est soldé. Le reste famille de {formatEur(billingData.familyResteAPayer)} concerne un autre membre
                        (même e-mail) : sélectionnez-le dans la liste pour saisir un règlement ou un acompte.
                      </div>
                    )}

                    {/* Règlement manuel (autres formations — pas enseignant) */}
                    {!loadingPayments && billingData.resteAPayer > 0 && !(billingData.inscriptions || []).some(
                      (ins: any) => ins.studentId === selectedStudentId && ins.isFormationEnseignant
                    ) && (
                      <div className="mb-8 bg-white border border-gray-200 rounded-2xl p-5 shadow-sm">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-ishes-blue mb-4">Saisir un règlement / acompte</h4>
                        <p className="text-[11px] text-gray-500 font-medium mb-4">
                          Chaque paiement partiel s&apos;ajoute au déjà payé. Le reste diminue jusqu&apos;à 0 €.
                        </p>
                        <div className="flex flex-col sm:flex-row gap-4 items-end">
                          <div className="flex-1 w-full space-y-2">
                            <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Méthode</label>
                            <select
                              value={settleMethod}
                              onChange={(e) => setSettleMethod(e.target.value)}
                              className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                            >
                              <option value="liquide">Espèces / Liquide</option>
                              <option value="virement">Virement bancaire</option>
                              <option value="cheque">Chèque</option>
                            </select>
                          </div>
                          <div className="flex-1 w-full space-y-2">
                            <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Montant (€)</label>
                            <input
                              type="number"
                              placeholder={`Ex: ${billingData.resteAPayer}`}
                              value={settleAmount}
                              onChange={(e) => setSettleAmount(e.target.value)}
                              max={billingData.resteAPayer}
                              className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                            />
                          </div>
                          <Button 
                            variant="ishes" 
                            disabled={isSettling || !settleAmount || Number(settleAmount) <= 0 || Number(settleAmount) > billingData.resteAPayer + 0.009}
                            onClick={handleManualSettle}
                            className="w-full sm:w-auto h-[46px] rounded-xl font-black uppercase tracking-widest text-[10px] px-8"
                          >
                            {isSettling ? <Loader2 className="w-4 h-4 animate-spin" /> : "Valider"}
                          </Button>
                        </div>
                      </div>
                    )}

                    {loadingPayments ? (
                      <div className="flex items-center justify-center py-8">
                        <Loader2 className="w-6 h-6 text-ishes-blue animate-spin mr-2" />
                        <span className="text-xs font-black text-gray-400 uppercase tracking-widest">Chargement des paiements...</span>
                      </div>
                    ) : payments.length > 0 ? (
                      <div className="space-y-4">
                        {payments.map((payment: any) => {
                          const paymentDate = new Date(payment.created_at).toLocaleDateString('fr-FR', {
                            day: 'numeric', month: 'long', year: 'numeric',
                            hour: '2-digit', minute: '2-digit'
                          });
                          const amountFormatted = new Intl.NumberFormat('fr-FR', {
                            style: 'currency', currency: payment.currency || 'EUR'
                          }).format(payment.amount);
                          const isFamily = payment.isFamilyPayment && payment.familyMembers?.length > 0;
                          const membersCount = payment.familyMembersCount || 1;

                          const isSucceeded = payment.status === 'succeeded' || payment.status === 'paid' || payment.status === 'paye';
                          return (
                            <div key={payment.id} className={`border rounded-2xl p-5 flex flex-col gap-3 ${isSucceeded
                              ? 'bg-ishes-blue/[0.03] border-ishes-blue/15'
                              : 'bg-red-50 border-red-100'
                              }`}>
                              {/* En-tête */}
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-start gap-3">
                                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-sm shrink-0 ${isSucceeded
                                    ? 'bg-ishes-blue/10 text-ishes-blue border border-ishes-blue/10'
                                    : 'bg-red-50 text-red-500 border border-red-100'
                                    }`}>
                                    <CreditCard className="w-5 h-5" />
                                  </div>
                                  <div>
                                    <div className="text-xs font-black text-ishes-dark flex items-center gap-2 flex-wrap">
                                      {payment.inscriptions?.formations?.title || 'Règlement Formation'}
                                      {payment.studentName && (
                                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 font-bold tracking-wider uppercase">
                                          {payment.studentName}
                                        </span>
                                      )}
                                      <PaymentSourceBadge sessionId={payment.stripe_session_id} stripeAccount={payment.stripe_account} />
                                    </div>
                                    <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mt-0.5">
                                      {isSucceeded ? 'Reçu le' : 'Échoué le'} {paymentDate}
                                    </div>
                                    {payment.status === 'failed' && payment.error_message && (
                                      <div className="text-[10px] text-red-500 font-bold mt-1 max-w-md">
                                        Motif du refus : {payment.error_message}
                                      </div>
                                    )}
                                    {isFamily && (
                                      <div className="flex items-center gap-1.5 mt-1.5">
                                        <Users className="w-3 h-3 text-blue-500" />
                                        <span className="text-[9px] font-black uppercase tracking-widest text-blue-600 bg-blue-50 px-2 py-0.5 rounded-lg">
                                          Règlement familial — {membersCount} élève{membersCount > 1 ? 's' : ''}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <div className="text-right shrink-0 flex flex-col items-end gap-1">
                                  <div className="text-sm font-black text-ishes-dark">{amountFormatted}</div>
                                  <span className={`inline-block px-2 py-0.5 text-[9px] font-black uppercase rounded-lg tracking-wider ${isSucceeded
                                    ? 'bg-ishes-blue/10 text-ishes-blue'
                                    : 'bg-red-100 text-red-600'
                                    }`}>
                                    {isSucceeded ? 'Payé' : 'Échoué'}
                                  </span>
                                  {isTestStripePayment(payment) && (
                                    <span className="inline-block px-2 py-0.5 text-[9px] font-black uppercase rounded-lg tracking-wider bg-amber-100 text-amber-700">
                                      Test — non compté
                                    </span>
                                  )}
                                  {isSucceeded && isLiveStripePayment(payment) && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); handleDownloadStripeReceipt(payment.id); }}
                                      disabled={loadingReceiptId === payment.id}
                                      className="mt-1 flex items-center gap-1 text-[9px] font-black text-ishes-blue hover:text-ishes-dark uppercase tracking-widest transition-colors disabled:opacity-50"
                                      title="Télécharger la facture Stripe"
                                    >
                                      {loadingReceiptId === payment.id ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Download className="w-3 h-3" />
                                      )}
                                      Facture
                                    </button>
                                  )}
                                  {payment.stripe_session_id?.startsWith('manual_') && (
                                    <button 
                                      onClick={(e) => { e.stopPropagation(); handleDeletePayment(payment.id); }}
                                      className="mt-1 flex items-center gap-1 text-[9px] font-black text-red-400 hover:text-red-600 uppercase tracking-widest transition-colors"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                      Supprimer
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Élèves couverts */}
                              {isFamily && (
                                <div className="border-t border-gray-100 pt-3 space-y-2">
                                  <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">
                                    Élèves couverts par ce règlement
                                  </p>
                                  {payment.familyMembers.map((member: any) => {
                                    const ins = member.inscription;
                                    const isResilie = ins?.status === 'resilie' || ins?.status === 'annule';
                                    const isPaid = ins?.paid_status === 'paye';
                                    return (
                                      <div
                                        key={member.id}
                                        className={`flex items-center justify-between px-3 py-2 rounded-xl ${isResilie ? 'bg-red-50 border border-red-100' : 'bg-white border border-gray-100'
                                          }`}
                                      >
                                        <div className="flex items-center gap-2">
                                          <div className={`w-6 h-6 rounded-lg flex items-center justify-center text-[8px] font-black ${isResilie ? 'bg-red-100 text-red-600' : 'bg-ishes-blue/10 text-ishes-blue'
                                            }`}>
                                            {member.firstName?.[0]}{member.lastName?.[0]}
                                          </div>
                                          <div>
                                            <span className="text-[11px] font-bold text-ishes-dark">
                                              {member.firstName} {member.lastName}
                                            </span>
                                            {ins?.formations?.title && (
                                              <span className="text-[9px] text-gray-400 ml-1">— {ins.formations.title}</span>
                                            )}
                                          </div>
                                        </div>
                                        <span className={`text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-lg ${isResilie
                                          ? 'bg-red-500 text-white'
                                          : isPaid
                                            ? 'bg-ishes-blue text-white'
                                            : 'bg-yellow-400 text-white'
                                          }`}>
                                          {isResilie ? 'Résilié' : isPaid ? 'Réglé' : 'En attente'}
                                        </span>
                                      </div>
                                    );
                                  })}
                                  <p className="text-[9px] text-gray-400 pt-1 leading-relaxed">
                                    💡 Ce règlement de <strong>{amountFormatted}</strong> couvre <strong>{membersCount} élève{membersCount > 1 ? 's' : ''}</strong>.
                                    En cas de résiliation d’un élève, le paiement reste enregistré pour la famille.
                                  </p>
                                </div>
                              )}

                              {/* ID Stripe */}
                              <div className="text-[9px] text-gray-300 truncate">
                                ID: {payment.stripe_session_id}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="bg-gray-50/50 border border-dashed border-gray-200 rounded-2xl p-8 text-center text-gray-400">
                        <CreditCard className="w-10 h-10 mx-auto mb-3 opacity-30 text-gray-400" />
                        <p className="font-bold text-gray-600 text-xs uppercase tracking-wider">Aucun règlement enregistré</p>
                        <p className="text-[10px] text-gray-400 mt-1">
                          Cet élève n’a pas encore effectué de paiements.
                        </p>
                      </div>
                    )}
                  </div>

                </div>
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center bg-white rounded-3xl shadow-sm border border-gray-100 text-center p-8">
                <div className="w-20 h-20 md:w-24 md:h-24 bg-gray-50 rounded-full flex items-center justify-center mb-6 shadow-inner">
                  <Users className="w-8 h-8 md:w-10 md:h-10 text-gray-200" />
                </div>
                <h3 className="text-xl md:text-2xl ishes-heading text-ishes-blue mb-2">Profil Étudiant</h3>
                <p className="ishes-label text-[10px] md:text-xs opacity-40 max-w-[200px] md:max-w-sm">Sélectionnez un étudiant pour visualiser son dossier complet.</p>
              </div>
            )}

            {/* Mobile close button / back button */}
            {selectedStudentId && (
              <button
                onClick={() => setSelectedStudentId(null)}
                className="lg:hidden absolute top-6 right-6 w-10 h-10 bg-ishes-dark text-white rounded-full flex items-center justify-center shadow-xl z-20 active:scale-90 transition-transform"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      </main>


      {/* ADD STUDENT MODAL */}
      {showAddModal && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2.5rem] w-full max-w-2xl shadow-2xl overflow-hidden border border-gray-100 flex flex-col max-h-[90vh]">
            <div className="p-8 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-black text-ishes-blue tracking-tight">Nouveau Dossier Élève</h3>
                <p className="text-xs font-medium text-gray-400 mt-1">Saisissez manuellement les informations pour créer un compte.</p>
              </div>
              <button onClick={() => setShowAddModal(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-8 space-y-8 custom-scrollbar">
              {/* Personal Info */}
              <div className="space-y-6">
                <div className="flex items-center gap-3">
                  <div className="w-1 h-4 bg-ishes-blue rounded-full"></div>
                  <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-ishes-blue">Informations Personnelles</h4>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Prénom</label>
                    <input
                      type="text"
                      placeholder="Ex: Omar"
                      value={formData.first_name}
                      onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Nom</label>
                    <input
                      type="text"
                      placeholder="Ex: Diallo"
                      value={formData.last_name}
                      onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Email</label>
                    <input
                      type="email"
                      placeholder="omar@exemple.com"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Téléphone</label>
                    <input
                      type="tel"
                      placeholder="06 XX XX XX XX"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                </div>
              </div>



              {/* Address */}
              <div className="space-y-2 pt-4 border-t border-gray-50">
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Adresse complète</label>
                <input
                  type="text"
                  placeholder="123 Rue de la Paix, Paris"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                />
              </div>

              {/* Règlement Manuel Section */}
              <div className="space-y-6 pt-4 border-t border-gray-50">
                <div className="flex items-center gap-3">
                  <div className="w-1 h-4 bg-ishes-blue rounded-full"></div>
                  <h4 className="text-[10px] font-black uppercase tracking-[0.2em] text-ishes-blue">Statut du Règlement & Paiement</h4>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Statut Financier</label>
                    <select
                      value={formData.payment_status}
                      onChange={(e) => setFormData({ ...formData, payment_status: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold appearance-none"
                    >
                      <option value="en_attente">En attente de paiement</option>
                      <option value="a_jour">Règlement Effectué (Payé)</option>
                    </select>
                  </div>

                  {formData.payment_status === 'a_jour' && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Moyen de paiement</label>
                      <select
                        value={formData.payment_method}
                        onChange={(e) => setFormData({ ...formData, payment_method: e.target.value })}
                        className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold appearance-none"
                      >
                        <option value="virement">🏦 Virement bancaire</option>
                        <option value="liquide">💵 Espèces / Liquide</option>
                      </select>
                    </div>
                  )}
                </div>

                {formData.payment_status === 'a_jour' && (
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Montant perçu (EUR)</label>
                    <input
                      type="number"
                      placeholder="Ex: 799"
                      value={formData.amount_paid}
                      onChange={(e) => setFormData({ ...formData, amount_paid: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="p-8 bg-gray-50/50 border-t border-gray-100 flex gap-4">
              <Button variant="ishes-outline" className="flex-1 h-12 rounded-2xl font-black uppercase tracking-widest text-[10px]" onClick={() => setShowAddModal(false)}>Annuler</Button>
              <Button variant="ishes" className="flex-[2] h-12 rounded-2xl font-black uppercase tracking-widest text-[10px]" disabled={isSubmitting} onClick={handleCreateStudent}>
                {isSubmitting ? "Création..." : "Enregistrer le dossier"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* EDIT STUDENT MODAL */}
      {showEditModal && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2.5rem] w-full max-w-2xl shadow-2xl overflow-hidden border border-gray-100 flex flex-col max-h-[90vh]">
            <div className="p-8 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-black text-ishes-blue tracking-tight">Modifier le Dossier</h3>
                <p className="text-xs font-medium text-gray-400 mt-1">Mise à jour des informations personnelles de l'élève.</p>
              </div>
              <button onClick={() => setShowEditModal(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-8 space-y-8 custom-scrollbar">
              <div className="space-y-6">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Prénom</label>
                    <input
                      type="text"
                      value={formData.first_name}
                      onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Nom</label>
                    <input
                      type="text"
                      value={formData.last_name}
                      onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Email</label>
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Téléphone</label>
                    <input
                      type="tel"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                </div>
              </div>



              {/* FACTURATION / PAIEMENT */}
              <div className="space-y-6 pt-4 border-t border-gray-50">
                <h4 className="text-[10px] font-black tracking-widest uppercase text-ishes-blue">Facturation & Paiement</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Statut du paiement</label>
                    <select
                      value={formData.payment_status}
                      onChange={(e) => setFormData({ ...formData, payment_status: e.target.value })}
                      disabled={(formData as any)._original_payment_status === 'a_jour'}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold appearance-none disabled:opacity-50"
                    >
                      <option value="en_attente">En attente de paiement</option>
                      <option value="a_jour">Règlement Effectué (Payé)</option>
                    </select>
                  </div>

                  {formData.payment_status === 'a_jour' && (formData as any)._original_payment_status === 'en_attente' && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Moyen de paiement</label>
                      <select
                        value={formData.payment_method}
                        onChange={(e) => setFormData({ ...formData, payment_method: e.target.value })}
                        className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold appearance-none"
                      >
                        <option value="virement">🏦 Virement bancaire</option>
                        <option value="liquide">💵 Espèces / Liquide</option>
                      </select>
                    </div>
                  )}
                </div>

                {formData.payment_status === 'a_jour' && (formData as any)._original_payment_status === 'en_attente' && (
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Montant perçu (EUR)</label>
                    <input
                      type="number"
                      placeholder="Ex: 799"
                      value={formData.amount_paid}
                      onChange={(e) => setFormData({ ...formData, amount_paid: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold"
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="p-8 bg-gray-50/50 border-t border-gray-100 flex gap-4">
              <Button variant="ishes-outline" className="flex-1 h-12 rounded-2xl font-black uppercase tracking-widest text-[10px]" onClick={() => setShowEditModal(false)}>Annuler</Button>
              <Button variant="ishes" className="flex-[2] h-12 rounded-2xl font-black uppercase tracking-widest text-[10px]" disabled={isSubmitting} onClick={handleUpdateStudent}>
                {isSubmitting ? "Mise à jour..." : "Enregistrer les modifications"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* SCOLARITE MODAL */}
      {showScolariteModal && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2.5rem] w-full max-w-md shadow-2xl overflow-hidden border border-gray-100">
            <div className="p-8">
              <div className="flex items-center justify-between mb-8">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-ishes-blue/10 rounded-xl flex items-center justify-center text-ishes-blue">
                    <GraduationCap className="w-5 h-5" />
                  </div>
                  <h3 className="text-xl font-black text-ishes-blue tracking-tight">
                    {scolariteInscriptionId ? "Modifier la formation" : "Ajouter une formation"}
                  </h3>
                </div>
                <button onClick={() => {
                  setShowScolariteModal(false);
                  setCustomExpectedAmount("");
                  setScolariteInscriptionId(null);
                  setScolariteFormationId(null);
                }} className="p-2 hover:bg-gray-100 rounded-full transition-colors text-gray-400">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4">
                <label className="text-[10px] font-black uppercase tracking-widest text-gray-400">
                  {scolariteInscriptionId ? "Nouvelle classe (même formation ou autre formation)" : "Sélectionner une classe"}
                </label>
                {scolariteInscriptionId ? (
                  <p className="text-[11px] text-gray-500 font-medium -mt-2">
                    L&apos;inscription actuelle est remplacée (pas de doublon). Les classes de la formation actuelle sont en tête de liste.
                  </p>
                ) : null}

                {/* Search Bar for Classes */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Rechercher une classe ou formation..."
                    value={classSearchQuery}
                    onChange={(e) => setClassSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-4 py-3 bg-gray-50 border border-gray-100 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-xs font-bold"
                  />
                </div>

                <div className="space-y-2 max-h-[300px] overflow-y-auto custom-scrollbar pr-2">
                  {classes.length === 0 && (
                    <p className="text-xs text-gray-400 font-medium py-6 text-center">Chargement des classes…</p>
                  )}
                  {classes
                    .filter(c =>
                      (c.name || '').toLowerCase().includes(classSearchQuery.toLowerCase()) ||
                      (c.formationTitle || '').toLowerCase().includes(classSearchQuery.toLowerCase())
                    )
                    // Modifier : classes de la formation actuelle d'abord, puis toutes les autres.
                    .sort((a, b) => {
                      if (!scolariteFormationId) return 0;
                      const aCur = a.formationId === scolariteFormationId ? 0 : 1;
                      const bCur = b.formationId === scolariteFormationId ? 0 : 1;
                      return aCur - bCur;
                    })
                    .map((c) => (
                      <button
                        key={c.id}
                        onClick={() => setTargetClassId(c.id)}
                        className={`w-full p-4 rounded-2xl border-2 text-left transition-all flex items-center justify-between ${targetClassId === c.id ? 'border-ishes-blue bg-ishes-blue/5 shadow-lg shadow-ishes-blue/10' : 'border-gray-100 hover:border-gray-200'}`}
                      >
                        <div>
                          <div className={`text-xs font-black uppercase tracking-tight ${targetClassId === c.id ? 'text-ishes-blue' : 'text-ishes-dark'}`}>{c.name}</div>
                          <div className="text-[10px] text-gray-400 font-medium">
                            {c.formationTitle}
                            {scolariteFormationId && c.formationId === scolariteFormationId && (
                              <span className="ml-1.5 rounded bg-ishes-blue/10 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-ishes-blue">Formation actuelle</span>
                            )}
                          </div>
                          {c.schedule && <div className="text-[10px] text-ishes-gold font-bold mt-0.5">{c.schedule}</div>}
                        </div>
                        {targetClassId === c.id && <CheckCircle2 className="w-4 h-4 text-ishes-blue" />}
                      </button>
                    ))}
                </div>
              </div>

              {(() => {
                const selectedClassObj = classes.find(c => c.id === targetClassId);
                if (!selectedClassObj) return null;
                const isFormationEnseignant = isFormationEnseignante({
                  title: selectedClassObj.formationTitle,
                  name: selectedClassObj.name,
                });

                return (
                  <div className="mt-4 pt-4 border-t border-gray-100 space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-ishes-blue">Tarif de la formation (Montant dû) {isFormationEnseignant ? '*' : ''}</label>
                    <input
                      type="number"
                      placeholder={isFormationEnseignant ? "Ex: 1200" : "Laissez vide pour utiliser le prix par défaut"}
                      value={customExpectedAmount}
                      onChange={(e) => setCustomExpectedAmount(e.target.value === "" ? "" : Number(e.target.value))}
                      className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:border-ishes-blue transition-all text-sm font-bold shadow-sm"
                      required={!!isFormationEnseignant}
                    />
                    <p className="text-[10px] text-gray-400 font-medium">
                      {isFormationEnseignant
                        ? "Obligatoire pour les formations enseignant (tarif sur devis). Les acomptes se saisissent ensuite dans la fiche élève."
                        : scolariteInscriptionId && scolariteFormationId && selectedClassObj.formationId !== scolariteFormationId
                          ? "Changement de formation : laissé vide, le montant dû devient le tarif de la nouvelle formation moins la remise déjà accordée (code promo, fratrie, offre). Les paiements déjà faits sont conservés."
                          : "Laissé vide, le montant dû actuel est conservé. Remplissez uniquement pour forcer un autre tarif (erreur de saisie, remise exceptionnelle)."}
                    </p>
                  </div>
                );
              })()}

              <div className="mt-10 flex gap-3">
                <Button variant="ishes-outline" className="flex-1 h-12 rounded-2xl" onClick={() => {
                  setShowScolariteModal(false);
                  setCustomExpectedAmount("");
                  setScolariteInscriptionId(null);
                  setScolariteFormationId(null);
                }}>Annuler</Button>
                <Button
                  variant="ishes"
                  className="flex-[2] h-12 rounded-2xl"
                  disabled={(() => {
                    if (isSubmitting || !targetClassId) return true;
                    const selectedClassObj = classes.find((c) => c.id === targetClassId);
                    const isEnseignant = isFormationEnseignante({
                      title: selectedClassObj?.formationTitle,
                      name: selectedClassObj?.name,
                    });
                    if (isEnseignant && (customExpectedAmount === "" || Number(customExpectedAmount) <= 0)) return true;
                    return false;
                  })()}
                  onClick={handleUpdateScolarite}
                >
                  {isSubmitting ? "Mise à jour..." : scolariteInscriptionId ? "Remplacer la classe" : "Ajouter la formation"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MESSAGE MODAL */}
      {showMessageModal && selectedStudent && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2.5rem] w-full max-w-lg shadow-2xl overflow-hidden border border-gray-100">
            <div className="p-8 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-[#086b51]/10 rounded-2xl flex items-center justify-center">
                  <Mail className="w-5 h-5 text-[#086b51]" />
                </div>
                <div>
                  <h3 className="text-base font-black text-ishes-blue tracking-tight">Message à {selectedStudent.name}</h3>
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">{selectedStudent.email}</p>
                </div>
              </div>
              <button onClick={() => setShowMessageModal(false)} className="p-2 hover:bg-gray-100 rounded-full transition-colors text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-8 space-y-6">
              {messageSent ? (
                <div className="flex flex-col items-center py-10 gap-4">
                  <div className="w-16 h-16 bg-emerald-50 rounded-full flex items-center justify-center">
                    <CheckCircle2 className="w-8 h-8 text-[#086b51]" />
                  </div>
                  <p className="font-black text-[#086b51] uppercase tracking-widest text-sm">Message envoyé !</p>
                  <p className="text-xs text-gray-400 font-medium">{selectedStudent.name} le recevra dans sa messagerie.</p>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">Votre message</label>
                    <textarea
                      rows={5}
                      value={messageContent}
                      onChange={(e) => setMessageContent(e.target.value)}
                      placeholder={`Écrivez votre message à ${selectedStudent.name}...`}
                      className="w-full px-5 py-4 bg-gray-50 border border-gray-100 rounded-2xl focus:outline-none focus:border-[#086b51]/30 focus:ring-2 focus:ring-[#086b51]/10 transition-all text-sm font-medium resize-none"
                      autoFocus
                    />
                  </div>
                  <div className="flex gap-3">
                    <Button variant="ishes-outline" className="flex-1 h-12 rounded-2xl font-black uppercase tracking-widest text-[10px]" onClick={() => setShowMessageModal(false)}>Annuler</Button>
                    <Button
                      variant="ishes"
                      className="flex-[2] h-12 rounded-2xl font-black uppercase tracking-widest text-[10px] shadow-lg shadow-[#086b51]/20"
                      disabled={messageSending || !messageContent.trim()}
                      onClick={handleSendMessageToStudent}
                    >
                      {messageSending ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Envoi...</> : <><Mail className="w-4 h-4 mr-2" />Envoyer</>}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* CHAT DRAWER */}
      {showMessageModal && selectedStudent && (
        <div className="fixed inset-0 z-[60] flex">
          {/* Overlay */}
          <div className="flex-1 bg-ishes-dark/40 backdrop-blur-sm" onClick={() => setShowMessageModal(false)} />

          {/* Drawer */}
          <div className="w-full max-w-md bg-white flex flex-col h-full shadow-2xl">
            {/* Header */}
            <div className="p-6 bg-white border-b border-gray-100 flex items-center gap-4 shrink-0">
              <div className="w-10 h-10 bg-[#086b51]/10 rounded-xl flex items-center justify-center shrink-0">
                <span className="text-sm font-black text-[#086b51]">{selectedStudent.avatar}</span>
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-black text-ishes-blue tracking-tight truncate">{selectedStudent.name}</h3>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <div className="w-1.5 h-1.5 bg-emerald-400 rounded-full" />
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Élève · {selectedStudent.enrolledClass}</span>
                </div>
              </div>
              <button onClick={() => setShowMessageModal(false)} className="w-9 h-9 flex items-center justify-center rounded-xl hover:bg-gray-100 transition-colors text-gray-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-gray-50/30">
              {chatLoading ? (
                <div className="flex items-center justify-center h-full">
                  <Loader2 className="w-8 h-8 animate-spin text-[#086b51]" />
                </div>
              ) : chatHistory.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full gap-3 text-gray-300">
                  <Mail className="w-12 h-12 opacity-20" />
                  <p className="text-[10px] font-black uppercase tracking-widest">Aucun échange pour le moment</p>
                  <p className="text-xs font-medium text-gray-400">Commencez la conversation ci-dessous</p>
                </div>
              ) : (
                chatHistory.map((msg, idx) => {
                  const isAdmin = msg.sender_id === 'admin_system';
                  return (
                    <div key={msg.id || idx} className={`flex gap-2.5 ${isAdmin ? 'flex-row-reverse' : 'flex-row'}`}>
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-black shrink-0 self-end ${isAdmin ? 'bg-[#086b51] text-white' : 'bg-gray-200 text-gray-600'
                        }`}>
                        {isAdmin ? 'A' : selectedStudent.avatar}
                      </div>
                      <div className={`max-w-[75%]`}>
                        <div className={`px-4 py-3 rounded-2xl text-sm font-medium leading-relaxed ${isAdmin
                          ? 'bg-[#086b51] text-white rounded-br-md shadow-md shadow-[#086b51]/20'
                          : 'bg-white text-gray-700 border border-gray-100 rounded-bl-md shadow-sm'
                          }`}>
                          {msg.content}
                        </div>
                        <span className={`text-[9px] font-bold text-gray-300 uppercase tracking-widest mt-1 block px-1 ${isAdmin ? 'text-right' : 'text-left'
                          }`}>
                          {new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Input */}
            <div className="p-4 bg-white border-t border-gray-100 shrink-0">
              <div className="bg-gray-50 rounded-2xl px-4 py-2 flex items-center gap-3 border border-gray-100 focus-within:border-[#086b51]/30 focus-within:ring-2 focus-within:ring-[#086b51]/10 transition-all">
                <input
                  type="text"
                  value={messageContent}
                  onChange={(e) => setMessageContent(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && handleSendMessageToStudent()}
                  placeholder={`Message à ${selectedStudent.name.split(' ')[0]}...`}
                  className="flex-1 bg-transparent border-none focus:ring-0 text-sm font-medium py-2 placeholder:text-gray-400"
                  autoFocus
                />
                <button
                  onClick={handleSendMessageToStudent}
                  disabled={messageSending || !messageContent.trim()}
                  className="w-9 h-9 bg-[#086b51] text-white rounded-xl flex items-center justify-center shadow-md shadow-[#086b51]/20 hover:scale-105 active:scale-95 transition-all disabled:opacity-40 disabled:scale-100 shrink-0"
                >
                  {messageSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE MODAL */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2rem] w-full max-w-sm shadow-2xl overflow-hidden border border-gray-100 text-center flex flex-col items-center p-8">
            <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center mb-6">
              <Trash2 className="w-8 h-8 text-red-500" />
            </div>
            <h3 className="text-xl font-black text-ishes-blue mb-2">Désinscrire l'élève ?</h3>
            <p className="text-xs text-gray-500 mb-8 leading-relaxed">
              Êtes-vous sûr de vouloir supprimer définitivement cet élève ? Cette action est irréversible et supprimera tout son historique (y compris son accès).
            </p>
            <div className="flex gap-3 w-full">
              <Button variant="outline" className="flex-1 rounded-xl h-12 border-gray-200 text-gray-600 font-bold" onClick={() => setShowDeleteConfirm(false)}>
                Annuler
              </Button>
              <Button variant="destructive" className="flex-1 rounded-xl h-12 font-bold" onClick={executeDeleteStudent} disabled={isDeletingStudent}>
                {isDeletingStudent ? <Loader2 className="w-5 h-5 animate-spin" /> : "Supprimer"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* CUSTOM ALERT MODAL */}
      {popupMsg && (
        <div className="fixed inset-0 bg-ishes-dark/60 backdrop-blur-sm z-[80] flex items-center justify-center p-4" onClick={() => setPopupMsg(null)}>
          <div className="bg-white rounded-[2rem] w-full max-w-sm shadow-2xl overflow-hidden border border-gray-100 text-center flex flex-col items-center p-8" onClick={e => e.stopPropagation()}>
            <div className={`w-16 h-16 rounded-full flex items-center justify-center mb-6 ${popupMsg.type === 'success' ? 'bg-emerald-50' : 'bg-red-50'}`}>
              {popupMsg.type === 'success' ? (
                <CheckCircle2 className="w-8 h-8 text-emerald-500" />
              ) : (
                <AlertCircle className="w-8 h-8 text-red-500" />
              )}
            </div>
            <h3 className="text-xl font-black text-ishes-blue mb-2">{popupMsg.title}</h3>
            <p className="text-sm text-gray-500 mb-8 leading-relaxed">
              {popupMsg.desc}
            </p>
            <Button variant={popupMsg.type === 'success' ? 'ishes' : 'outline'} className="w-full rounded-xl h-12 font-black tracking-widest uppercase text-xs" onClick={() => setPopupMsg(null)}>
              Compris
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Synchro Stripe légère (route dédiée, hors file des Server Actions). `true` = des paiements ont changé. */
async function runRecentStripeSync(): Promise<boolean> {
  try {
    const r = await fetch("/api/admin/stripe-recent-sync", { method: "POST" });
    if (!r.ok) return false;
    const body = (await r.json()) as { changed?: boolean };
    return body.changed === true;
  } catch {
    return false;
  }
}

export default function EtudiantsPage() {
  return (
    <Suspense fallback={
      <div className="h-screen w-full bg-white flex items-center justify-center">
        <Loader2 className="w-10 h-10 text-ishes-blue animate-spin" />
      </div>
    }>
      <EtudiantsContent />
    </Suspense>
  );
}
