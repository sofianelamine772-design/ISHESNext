"use client";

import { Suspense, useState, useEffect, useRef, type ChangeEvent, type MouseEvent } from "react";
import PhoneInput, { isPossiblePhoneNumber } from 'react-phone-number-input';
import 'react-phone-number-input/style.css';
import { useSearchParams, useRouter } from "next/navigation";
import { PROGRAMS_DATA } from "@/lib/programs-data";
import { motion, AnimatePresence } from "framer-motion";
import { CheckCircle2, ChevronRight, ArrowRight, User, Mail, Phone, BookOpen, GraduationCap, Users, Plus, Trash2, ArrowLeft, Monitor, MessageSquareText, Search, Gift } from "lucide-react";
import Link from "next/link";
import { registerStudentAction } from "@/app/actions/students";
import { ArabicBackground } from "@/components/ArabicBackground";
import { areClassesAllFull, isClassFull, type SlotStatusRow } from "@/lib/class-availability";
import { PRESENTIEL_CLASSES, FEMME_DEBUTANTE_CLASS_ID, FEMME_INTERMEDIAIRE_CLASS_ID, resolvePresentielCheckoutSlug, type PresentielClass } from "@/lib/presentiel-data";
import { DISTANCE_CLASSES } from "@/lib/distance-data";
import { addedFormationCharge, getFamilyCheckoutTotal, getNamedChildren, getSiblingDiscount } from "@/lib/pricing";
import { PresentielChoicePicker, PresentielHorairePicker } from "@/components/vitrine/PresentielHorairePicker";
import { cn } from "@/lib/utils";
import { canonicalFormationSlug, formationSearchText } from "@/lib/formation-aliases";
import { getActivePromoCampaign } from "@/lib/promo-campaign";
import { DISTANCIEL_OFFER, addedFormationOfferPrice, applyDistancielOffer, isPackOfferedWith } from "@/lib/distanciel-offer";

// Form Component wrapped in Suspense so useSearchParams doesn't break static generation
function InscriptionForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlPlanId = searchParams?.get("plan");
  const urlSlot = searchParams?.get("slot");
  
  let planId = urlPlanId;
  let slot = urlSlot;
  const originalPlanId = urlPlanId;

  if (planId === 'enfant-mercredi-presentiel') {
    planId = 'presentiel-global';
    if (!slot) slot = 'mercredi';
  } else if (planId === 'enfant-samedi-presentiel') {
    planId = 'presentiel-global';
    if (!slot) slot = 'samedi';
  } else if (planId === 'enfant-dimanche-presentiel') {
    planId = 'presentiel-global';
    if (!slot) slot = 'dimanche';
  } else if (planId === 'femme-debutante-presentiel' || planId === 'femme_debutante_presentiel') {
    slot = 'dimanche';
  } else if (planId === 'femme-intermediaire-presentiel' || planId === 'femme_intermediaire_presentiel') {
    slot = 'samedi';
  } else if (planId) {
    // Alias / anciens doublons (tilawa → memoriser_coran, arabe_coran_junior…)
    planId = canonicalFormationSlug(planId);
  }

  const level = searchParams?.get("level");
  const classIdParam = searchParams?.get("classId");
  const selectedClass = classIdParam ? PRESENTIEL_CLASSES.find(c => c.id === parseInt(classIdParam)) : null;
  const audienceParam = searchParams?.get("audience");

  // Un créneau d'URL qui ne correspond à aucune classe (ex: mardi-vendredi, samedi-sirah)
  // verrouillait les menus Jour/Niveau/Horaire sur une liste vide.
  if (planId === 'presentiel-global' && slot) {
    const slotNorm = slot.toLowerCase();
    const audienceFilter: "enfant" | "adulte" | null =
      audienceParam === "enfant" || slotNorm === "mercredi"
        ? "enfant"
        : audienceParam === "adulte"
          ? "adulte"
          : null;
    const hasMatchingClass = PRESENTIEL_CLASSES.some((c) =>
      c.planId === "presentiel-global" &&
      c.slotKey === slotNorm &&
      (audienceFilter ? c.audience === audienceFilter : true)
    );
    if (!hasMatchingClass) {
      slot = null;
    }
  }

  const isFemmePresentielPlan =
    planId === 'femme-debutante-presentiel' ||
    planId === 'femme-intermediaire-presentiel' ||
    planId === 'femme_debutante_presentiel' ||
    planId === 'femme_intermediaire_presentiel';
  const showsAdultPresentielPicker = planId === 'presentiel-global' || isFemmePresentielPlan;

  // Redirection if no plan selected
  useEffect(() => {
    if (!originalPlanId) {
      router.replace("/program");
    }
  }, [originalPlanId, router]);

  const [step, setStep] = useState(1);
  const [formData, setFormData] = useState({
    prenom: "",
    nom: "",
    email: "",
    telephone: "",
    niveau: "",
    slot: "",
    horaire: "",
    classId: "",
    parentPrenom: "",
    parentNom: ""
  });

  const [registrationType, setRegistrationType] = useState<"self" | "child">("self");
  const [childrenList, setChildrenList] = useState([{ prenom: "", nom: "", niveau: "", slot: "", horaire: "", classId: "" }]);
  const [loadingCheckout, setLoadingCheckout] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [additionalCourses, setAdditionalCourses] = useState<string[]>([]);
  const [searchCourseQuery, setSearchCourseQuery] = useState("");
  const [slotsStatus, setSlotsStatus] = useState<SlotStatusRow[]>([]);

  const distanceCoursesList: Array<{
    id: string;
    title: string;
    audience: "Adulte" | "Enfant" | "Adulte et enfant";
    detail: string;
    price: number | null;
  }> = [
    { id: "tajwid_standard", title: "Tajwid", audience: "Adulte", detail: "À distance", price: 649 },
    { id: "tajwid_enfant_distance", title: "Tajwid", audience: "Enfant", detail: "À distance", price: 399 },
    { id: "tajwid_intensif", title: "Tajwid intensif", audience: "Adulte", detail: "À distance · 3 mois", price: 649 },
    { id: "arabe_adulte", title: "Arabe", audience: "Adulte", detail: "À distance", price: 649 },
    { id: "arabe_enfant_distance", title: "Arabe", audience: "Enfant", detail: "À distance", price: 399 },
    { id: "memoriser_coran", title: "Mémorisation du Coran (Hifz) · Tilawa", audience: "Adulte", detail: "À distance", price: 399 },
    { id: "fiqh_malikite", title: "Fiqh Mâlikite", audience: "Adulte", detail: "À distance", price: 399 },
    { id: "al_aqida", title: "Al-Aqîda", audience: "Adulte", detail: "À distance", price: 399 },
    { id: "as_sirah", title: "Sîrah", audience: "Adulte", detail: "À distance", price: 649 },
    { id: "sciences_du_coran", title: "Sciences du Coran", audience: "Adulte", detail: "À distance", price: 399 },
    { id: "spiritualite_islam", title: "Spiritualité", audience: "Adulte", detail: "À distance", price: 399 },
    { id: "civilisation_arabo_musulmane", title: "Civilisation arabo-musulmane", audience: "Adulte", detail: "À distance · 4-5 mois", price: 349 },
    { id: "tarbiya_islamiya", title: "Tarbiya Islamiya", audience: "Enfant", detail: "À distance", price: 399 },
    { id: "femme-debutante-presentiel", title: "Arabe et Tajwid · débutante", audience: "Adulte", detail: "Présentiel · dimanche", price: 649 },
    { id: "femme-intermediaire-presentiel", title: "Arabe et Tajwid · 2e année", audience: "Adulte", detail: "Présentiel · samedi", price: 649 },
    { id: "enfant-mercredi-presentiel", title: "Scolarité enfants", audience: "Enfant", detail: "Présentiel · mercredi", price: 480 },
    { id: "enfant-samedi-presentiel", title: "Scolarité enfants", audience: "Enfant", detail: "Présentiel · samedi", price: 480 },
    { id: "enfant-dimanche-presentiel", title: "Scolarité enfants", audience: "Enfant", detail: "Présentiel · dimanche", price: 480 },
    { id: "pack_accompagnement", title: "Pack Accompagnement", audience: "Adulte", detail: "Suivi pédagogique", price: 49 },
    { id: "correction_fatiha", title: "Cours de Fatiha", audience: "Adulte", detail: "À distance", price: 0 },
    { id: "cours_particuliers", title: "Cours particuliers", audience: "Adulte et enfant", detail: "À distance", price: null },
    { id: "formation_enseignante_tajwid", title: "Formation enseignant Tajwid", audience: "Adulte", detail: "À distance", price: null },
    { id: "formation_enseignante_tarbya", title: "Formation enseignant Tarbiya", audience: "Adulte", detail: "À distance", price: null },
  ];

  const [showChildHoraireError, setShowChildHoraireError] = useState<{ [key: number]: boolean }>({});
  const [showAdultHoraireError, setShowAdultHoraireError] = useState(false);
  const [showChildNiveauError, setShowChildNiveauError] = useState<{ [key: number]: boolean }>({});
  const [showAdultNiveauError, setShowAdultNiveauError] = useState(false);
  const [showHorairePopup, setShowHorairePopup] = useState(false);

  const formContainerRef = useRef<HTMLDivElement>(null);

  // Centrer le formulaire à chaque changement d'étape
  useEffect(() => {
    if (formContainerRef.current) {
      // Utilisation de la méthode native du navigateur pour centrer de façon fiable, peu importe la taille de l'écran ou de l'étape
      setTimeout(() => {
        formContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 50);
    }
  }, [step]);

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch('/api/classes/status');
        const data = await res.json();
        if (Array.isArray(data)) setSlotsStatus(data);
      } catch (err) {
        console.error("Failed to fetch slots status", err);
      }
    };
    fetchStatus();
  }, []);

  useEffect(() => {
    if (!slotsStatus.length) return;
    setChildrenList((prev) => prev.map((child) => {
      const id = parseInt(child.classId, 10);
      if (id && isClassFull(slotsStatus, id)) {
        return { ...child, classId: "", horaire: "" };
      }
      return child;
    }));
    setFormData((prev) => {
      const id = parseInt(prev.classId, 10);
      if (id && isClassFull(slotsStatus, id)) {
        return { ...prev, classId: "", horaire: "" };
      }
      return prev;
    });
  }, [slotsStatus]);

  const isLevelAvailableOnDay = (niveauKey: string, audience: "enfant" | "adulte", type?: "femme") => {
    if (planId !== 'presentiel-global' || !slot) return true;
    return PRESENTIEL_CLASSES.some(c =>
      c.planId === 'presentiel-global' &&
      c.audience === audience &&
      (type ? c.type === type : true) &&
      c.niveauKey === niveauKey &&
      c.slotKey?.toLowerCase() === slot.toLowerCase()
    );
  };

  // Tarif catalogue (hors offre). Le tarif réellement affiché/facturé passe par getBasePriceOfPlan.
  const getCatalogPriceOfPlan = (plan: string | null): number => {
    if (!plan) return 349;
    const normalized = plan.toLowerCase().replace(/-/g, '_');

    // 1. Lire le prix exact depuis la source de vérité (PROGRAMS_DATA)
    const program = PROGRAMS_DATA[normalized];
    if (program && program.price) {
      // Ex: "480 €" -> 480
      const parsedPrice = parseInt(program.price.replace(/\D/g, ''));
      if (!isNaN(parsedPrice) && parsedPrice > 0) return parsedPrice;
    }

    // 2. Si le plan n'est pas dans PROGRAMS_DATA (ex: presentiel-global ou si le slot correspond à un cours présentiel)
    const currentSlot = (formData?.slot || slot || "").toLowerCase();
    const isChildSlot = (childrenList?.[0]?.slot || "").toLowerCase();

    const selectedClassId = parseInt(String(formData?.classId || classIdParam || ''), 10);
    if (selectedClassId === FEMME_DEBUTANTE_CLASS_ID || selectedClassId === FEMME_INTERMEDIAIRE_CLASS_ID) return 649;

    if (normalized === 'femme_debutante_presentiel' || normalized === 'femme_intermediaire_presentiel') return 649;

    if (
      normalized === 'presentiel_global' || 
      normalized.includes('presentiel') || 
      normalized === 'arabe_coran_junior' ||
      (normalized === 'tajwid_standard' && audienceParam === 'enfant') ||
      currentSlot === 'samedi' || 
      currentSlot === 'dimanche' || 
      currentSlot === 'mardi-vendredi' || 
      currentSlot === 'mercredi-dimanche' || 
      currentSlot === 'mercredi-dimanche-hifdh' || 
      currentSlot === 'samedi-sirah' ||
      isChildSlot === 'mercredi' ||
      isChildSlot === 'samedi' ||
      isChildSlot === 'dimanche'
    ) {
      return 480; // Tarif présentiel
    }

    if (normalized === 'tarbiya_islamiya') return 249;
    if (normalized === 'tajwid_intensif') return 649;
    if (normalized === 'sciences_du_coran') return 399;
    if (normalized === 'spiritualite_islam') return 399;
    if (normalized === 'al_aqida') return 250;
    if (normalized === 'as_sirah') return 649;
    if (normalized === 'pack_accompagnement') return 49;
    if (normalized === 'correction_fatiha') return 0;
    if (normalized === 'cours_particuliers') return 0;

    return 349; // Tarif de secours
  };

  const namedChildren = registrationType === 'child' ? getNamedChildren(childrenList) : [];

  const isDistanceChildPlan =
    planId === 'arabe_enfant_distance' ||
    planId === 'tajwid_enfant_distance' ||
    planId === 'tarbiya_islamiya';
  const childNeedsClassId = planId === 'presentiel-global' || isDistanceChildPlan;

  const step1BlockReason = (() => {
    if (registrationType === 'child') {
      if (!formData.parentPrenom?.trim() || !formData.parentNom?.trim()) {
        return "Indiquez le prénom et le nom du représentant.";
      }
      const incompleteChild = childrenList.find((c) => {
        const hasIdentity = Boolean(c.prenom?.trim() && c.nom?.trim());
        if (!hasIdentity) return false;
        if (childNeedsClassId && !c.classId) return true;
        return false;
      });
      if (incompleteChild) {
        if (planId === 'presentiel-global') {
          return "Choisissez l'horaire disponible (matin / après-midi) pour chaque enfant — le niveau seul ne suffit pas.";
        }
        return "Sélectionnez la classe / le créneau pour chaque enfant.";
      }
      const missingChildIdentity = childrenList.some((c) => !c.prenom?.trim() || !c.nom?.trim());
      if (missingChildIdentity) {
        return "Renseignez le prénom et le nom de chaque enfant.";
      }
    } else {
      if (!formData.prenom?.trim() || !formData.nom?.trim()) {
        return "Indiquez votre prénom et votre nom.";
      }
      if (showsAdultPresentielPicker && !formData.classId) {
        return "Choisissez votre horaire disponible pour continuer.";
      }
    }
    if (!formData.email?.trim() || !formData.email.includes('@')) {
      return "Indiquez une adresse e-mail valide.";
    }
    if (!formData.telephone || !isPossiblePhoneNumber(formData.telephone)) {
      return "Indiquez un numéro de téléphone mobile complet (ex. 06 XX XX XX XX).";
    }
    return null;
  })();

  const isStep1ContinueDisabled = Boolean(step1BlockReason);
  const isPresentielCart = () => {
    const normalized = (planId || "").toLowerCase().replace(/-/g, '_');
    const currentSlot = (formData?.slot || slot || "").toLowerCase();
    const isChildSlot = (childrenList?.[0]?.slot || "").toLowerCase();
    
    return normalized === 'presentiel_global' || 
           normalized.includes('presentiel') || 
           normalized === 'arabe_coran_junior' ||
           (normalized === 'tajwid_standard' && audienceParam === 'enfant') ||
           currentSlot === 'samedi' || 
           currentSlot === 'dimanche' || 
           currentSlot === 'mardi-vendredi' || 
           currentSlot === 'mercredi-dimanche' || 
           currentSlot === 'mercredi-dimanche-hifdh' || 
           currentSlot === 'samedi-sirah' ||
           isChildSlot === 'mercredi' ||
           isChildSlot === 'samedi' ||
           isChildSlot === 'dimanche';
  };

  // Offre distanciel (−50 €, pack offert) : même règle que /api/checkout (jamais sur un panier présentiel).
  const planOfferFormation = () => ({
    slug: planId,
    type: isPresentielCart() ? 'presentiel' : 'distanciel',
  });
  const planOffer = () => applyDistancielOffer(getCatalogPriceOfPlan(planId), planOfferFormation());
  const packOfferedWithPlan = () => isPackOfferedWith(planOfferFormation());
  // Tarif barré affiché : pour le pack offert, sa valeur annoncée (399 €), pas son prix de vente (49 €).
  const planStruckPrice = () =>
    planOffer().current === 0 && (planId || "").toLowerCase().replace(/-/g, "_") === DISTANCIEL_OFFER.packSlug
      ? DISTANCIEL_OFFER.packValueEuros
      : planOffer().original;

  // Pack Accompagnement offert : ajouté d'office au panier d'une formation à distance
  // (l'élève peut le retirer). Facturé 0 € par /api/checkout.
  useEffect(() => {
    if (!packOfferedWithPlan()) return;
    if ((planId || "").toLowerCase().replace(/-/g, "_") === DISTANCIEL_OFFER.packSlug) return; // le pack est déjà la formation choisie
    setAdditionalCourses((prev) =>
      prev.includes(DISTANCIEL_OFFER.packSlug) ? prev : [...prev, DISTANCIEL_OFFER.packSlug],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, registrationType]);

  const getBasePriceOfPlan = (plan: string | null): number =>
    plan === planId ? planOffer().current : getCatalogPriceOfPlan(plan);

  const quoteAddOn = (id: string) => {
    const course = distanceCoursesList.find((c) => c.id === id);
    if (!course || course.price == null) return 0;
    const unit = addedFormationOfferPrice(course.price, { slug: course.id }, planOfferFormation()).current;
    return addedFormationCharge(unit, course.id, registrationType, namedChildren.length);
  };

  const isOfferedAddOn = (course: (typeof distanceCoursesList)[number]) =>
    course.price != null && course.price > 0 &&
    addedFormationOfferPrice(course.price, { slug: course.id }, planOfferFormation()).offered;

  const addOnPriceLabel = (course: (typeof distanceCoursesList)[number]) => {
    if (course.price == null) return "Sur devis";
    if (course.price === 0) return "Gratuit";
    if (isOfferedAddOn(course)) return "Offert";
    return `${quoteAddOn(course.id)} €`;
  };

  const isSamePlan = (a: string | null, b: string) =>
    Boolean(a) && a!.replace(/-/g, "_") === b.replace(/-/g, "_");

  // Cours déjà choisi (cursus principal) ou déjà ajouté : ne doit jamais réapparaître dans la liste.
  const isScolariteEnfantPresentiel = (id: string | null) => /^enfant[-_].*presentiel$/.test(id || "");
  const isAlreadyChosen = (id: string) =>
    isSamePlan(planId, id) ||
    isSamePlan(originalPlanId, id) ||
    additionalCourses.includes(id) ||
    // Scolarité enfants présentiel : un seul créneau possible (mercredi/samedi/dimanche)
    ((isScolariteEnfantPresentiel(id)) &&
      (isScolariteEnfantPresentiel(originalPlanId) || planId === "presentiel-global"));

  const getPrice = () => {
    const basePrice = getBasePriceOfPlan(planId);
    // Même règle que /api/checkout : réduction fratrie pour TOUTE inscription multi-enfants
    // (présentiel et distanciel), sinon l’UI affiche trop cher vs Stripe / dette.
    let total = registrationType === 'child'
      ? getFamilyCheckoutTotal(basePrice, namedChildren.length)
      : basePrice;
    
    additionalCourses.forEach(id => {
      total += quoteAddOn(id);
    });

    return total;
  };

  const siblingDiscount =
    registrationType === 'child' ? getSiblingDiscount(namedChildren.length) : 0;

  const [selectedInstallments, setSelectedInstallments] = useState<1 | 3 | 5 | 10>(1);
  const [promoCodeInput, setPromoCodeInput] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<{ code: string; discountEuros: number } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [promoChecking, setPromoChecking] = useState(false);
  const activePromo = getActivePromoCampaign();

  // Campagne promo en cours : on pré-remplit le code (la remise reste validée par Stripe).
  useEffect(() => {
    if (activePromo?.code) setPromoCodeInput((prev) => prev || activePromo.code || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (getPrice() < 100) {
      setSelectedInstallments(1);
    }
  }, [childrenList.length, registrationType, planId, additionalCourses.length]);

  const handleCheckout = async () => {
    // === VALIDATION AVANT PAIEMENT (Correction du bug à la source) ===
    const isDistanceChildPlan = planId === 'arabe_enfant_distance' || planId === 'tajwid_enfant_distance' || planId === 'tarbiya_islamiya';
    if (registrationType === 'child' && (planId === 'presentiel-global' || (planId === 'tajwid_standard' && audienceParam === 'enfant') || isDistanceChildPlan)) {
      const missingClass = childrenList.find(c => !c.classId || !c.niveau);
      if (missingClass) {
        alert("Veuillez sélectionner le niveau pour chaque enfant avant de procéder au paiement.");
        return;
      }
    }

    setLoadingCheckout(true);
    try {
      console.log("Starting checkout process...");
      const totalPrice = getPrice();
      console.log("Total price:", totalPrice);

      // CORRECTION DÉFINITIVE: Si c'est un enfant inscrit en Tajwid Standard, on le bascule de force sur "presentiel-global"
      // car les horaires affichés et choisis sont ceux du présentiel !
      const isChildTajwidError = registrationType === 'child' && planId === 'tajwid_standard' && audienceParam === 'enfant';
      const classIdsForCheckout = (registrationType === 'child'
        ? namedChildren.map((c) => parseInt(String(c.classId), 10))
        : [parseInt(String(formData.classId || ''), 10)]
      ).filter((id) => !Number.isNaN(id));
      const finalPlanIdToSend = resolvePresentielCheckoutSlug(
        isChildTajwidError ? 'presentiel-global' : (planId || "formation_generale"),
        classIdsForCheckout,
      );

      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          planId: finalPlanIdToSend,
          title: planName || "Formation ISHES",
          price: totalPrice + " €",
          mode: (finalPlanIdToSend === 'tajwid_standard' || finalPlanIdToSend === 'presentiel-global') ? "presentiel" : "distanciel",
          slot: (registrationType === 'child' ? childrenList[0]?.slot : formData.slot) || slot || "",
          classId: formData.classId || "",
          classIds: registrationType === 'child' ? childrenList.map(c => c.classId) : [formData.classId],
          email: formData.email,
          telephone: formData.telephone,
          registrationType: registrationType,
          installments: selectedInstallments,
          promoCode: !isPresentielCart() ? (appliedPromo?.code || promoCodeInput || undefined) : undefined,
          prenom: formData.prenom,
          nom: formData.nom,
          niveau: formData.niveau,
          parentPrenom: formData.parentPrenom,
          parentNom: formData.parentNom,
          orderBump: additionalCourses.length > 0 ? additionalCourses.join(',') : undefined,
          childrenList: registrationType === 'child' ? namedChildren.map(c => ({
            prenom: c.prenom,
            nom: c.nom,
            classId: c.classId,
            niveau: c.niveau
          })) : []
        }),
      });

      const data = await response.json();
      console.log("Response from API:", data);

      if (!response.ok) {
        throw new Error(data.error || "Erreur serveur");
      }

      if (data.url) {
        console.log("Redirecting to:", data.url);
        window.location.href = data.url;
      } else {
        throw new Error("Pas d'URL de redirection reçue");
      }
    } catch (error: any) {
      console.error("DEBUG CHECKOUT ERROR:", error);
      alert("ERREUR DÉTAILLÉE : " + (error.stack || error.message || error));
    } finally {
      setLoadingCheckout(false);
    }
  };

  const handleChildInputChange = (index: number, field: string, value: string) => {
    setChildrenList(prev => {
      const updated = [...prev];
      const child = { ...updated[index], [field]: value };

      if (planId === 'presentiel-global') {
        const slotVal = child.slot || (slot ? slot.toLowerCase() : "");
        if (field === 'slot') {
          child.niveau = "";
          child.horaire = "";
          child.classId = "";
        } else if (field === 'niveau') {
          child.horaire = "";
          child.classId = "";

          if (slotVal && child.niveau) {
            const matchingClasses = PRESENTIEL_CLASSES.filter(c =>
              c.planId === 'presentiel-global' &&
              c.audience === 'enfant' &&
              c.slotKey === slotVal.toLowerCase() &&
              c.niveauKey === child.niveau
            );
            const openClasses = matchingClasses.filter((c) => !isClassFull(slotsStatus, c.id));
            if (openClasses.length === 1) {
              child.classId = openClasses[0].id.toString();
              child.horaire = openClasses[0].horaire;
            } else {
              child.classId = "";
              child.horaire = "";
              if (openClasses.length > 1) {
                queueMicrotask(() => setShowHorairePopup(true));
              }
            }
          }
        } else if (field === 'classId') {
          if (value) {
            const matchingClass = PRESENTIEL_CLASSES.find(c => c.id === parseInt(value));
            if (matchingClass) {
              child.classId = value;
              child.horaire = matchingClass.horaire;
              queueMicrotask(() => setShowHorairePopup(false));
            } else {
              child.classId = "";
              child.horaire = "";
            }
          } else {
            child.classId = "";
            child.horaire = "";
          }
        }
      }

      updated[index] = child;
      return updated;
    });
  };

  const childFormations = [
    'arabe_coran_junior',
    'arabe-coran-junior',
    'tarbiya_islamiya',
    'tajwid_enfant',
    'presentiel-enfant'
  ];

  const isForcedChild =
    childFormations.includes(planId || "") ||
    audienceParam === "enfant" ||
    (selectedClass && selectedClass.audience === 'enfant') ||
    (planId === 'presentiel-global' && slot && slot.toLowerCase() === 'mercredi') ||
    (planId === 'tajwid_standard' && audienceParam === 'enfant');

  const isForcedSelf =
    audienceParam === "adulte" ||
    (selectedClass && selectedClass.audience === 'adulte') ||
    (planId === 'presentiel-global' && slot && ['lundi', 'mardi'].includes(slot.toLowerCase())) ||
    (planId === 'tajwid_standard' && audienceParam === 'adulte');

  useEffect(() => {
    if (planId) {
      if (isForcedChild) {
        setRegistrationType("child");
      } else if (isForcedSelf) {
        setRegistrationType("self");
      } else {
        setRegistrationType("self");
      }
    }
  }, [planId, slot, audienceParam, isForcedChild, isForcedSelf]);

  useEffect(() => {
    if (selectedClass) {
      setFormData(prev => ({ ...prev, niveau: selectedClass.niveauKey, slot: selectedClass.slotKey, horaire: selectedClass.horaire, classId: selectedClass.id.toString() }));
      setChildrenList(prev => prev.map(c => ({ ...c, niveau: selectedClass.niveauKey, slot: selectedClass.slotKey, horaire: selectedClass.horaire, classId: selectedClass.id.toString() })));
    } else {
      let initSlot = slot ? slot.toLowerCase() : "";
      let initNiveau = level || "";
      let initHoraire = "";
      let initClassId = "";

      if (planId === 'femme_intermediaire_presentiel' || planId === 'femme-intermediaire-presentiel') {
        initClassId = "25";
        initSlot = initSlot || "samedi";
        initNiveau = initNiveau || "femme_intermediaire";
        initHoraire = PRESENTIEL_CLASSES.find(c => c.id === 25)?.horaire || "";
      } else if (planId === 'femme_debutante_presentiel' || planId === 'femme-debutante-presentiel') {
        initClassId = "24";
        initSlot = initSlot || "dimanche";
        initNiveau = initNiveau || "femme_debutante";
        initHoraire = PRESENTIEL_CLASSES.find(c => c.id === 24)?.horaire || "";
      } else if (planId === 'presentiel-global' && initSlot && initNiveau) {
        const aud = registrationType === 'child' ? 'enfant' : 'adulte';
        const matchingClasses = PRESENTIEL_CLASSES.filter(c =>
          c.planId === 'presentiel-global' &&
          c.audience === aud &&
          c.slotKey === initSlot &&
          c.niveauKey === initNiveau
        );
        if (matchingClasses.length === 1) {
          initHoraire = matchingClasses[0].horaire;
          initClassId = matchingClasses[0].id.toString();
        }
      }

      setFormData(prev => ({
        ...prev,
        niveau: initNiveau,
        slot: initSlot,
        horaire: initHoraire,
        classId: initClassId
      }));
      setChildrenList(prev => prev.map(c => ({
        ...c,
        niveau: initNiveau,
        slot: initSlot,
        horaire: initHoraire,
        classId: initClassId
      })));
    }
  }, [selectedClass, level, slot, registrationType, planId]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    let finalValue = value;

    if (name === 'telephone') {
      if (value === '' || value === '+' || value === '+3' || value === '+33' || value === '+33 ') {
        // Permettre d'effacer complètement le champ
        finalValue = '';
      } else {
        // Extraire uniquement les chiffres
        let digits = value.replace(/[^0-9]/g, '');
        // Gérer les différents formats d'entrée (avec ou sans +33, avec ou sans 0 initial)
        if (digits.startsWith('33')) {
          digits = digits.substring(2);
        } else if (digits.startsWith('0')) {
          digits = digits.substring(1);
        }
        // Limiter à 9 chiffres après le +33
        finalValue = '+33 ' + digits.substring(0, 9);
      }
    }

    setFormData(prev => {
      const updated = { ...prev, [name]: finalValue };

      if (showsAdultPresentielPicker) {
        const slotVal = updated.slot || (slot ? slot.toLowerCase() : "");
        if (name === 'slot') {
          updated.niveau = "";
          updated.horaire = "";
          updated.classId = "";
        } else if (name === 'niveau') {
          updated.horaire = "";
          updated.classId = "";

          if (slotVal && updated.niveau) {
            const matchingClasses = PRESENTIEL_CLASSES.filter(c =>
              c.planId === 'presentiel-global' &&
              c.audience === 'adulte' &&
              c.type === 'femme' &&
              c.slotKey === slotVal.toLowerCase() &&
              c.niveauKey === updated.niveau
            );
            const openClasses = matchingClasses.filter((c) => !isClassFull(slotsStatus, c.id));
            if (openClasses.length === 1) {
              updated.classId = openClasses[0].id.toString();
              updated.horaire = openClasses[0].horaire;
            } else {
              updated.classId = "";
              updated.horaire = "";
              if (openClasses.length > 1) {
                queueMicrotask(() => setShowHorairePopup(true));
              }
            }
          }
        } else if (name === 'classId') {
          if (value) {
            const matchingClass = PRESENTIEL_CLASSES.find(c => c.id === parseInt(value));
            if (matchingClass) {
              updated.classId = value;
              updated.horaire = matchingClass.horaire;
            } else {
              updated.classId = "";
              updated.horaire = "";
            }
          } else {
            updated.classId = "";
            updated.horaire = "";
          }
        }
      }
      return updated;
    });
  };

  const nextStep = () => {
    setStep(prev => prev + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const prevStep = () => {
    setStep(prev => prev - 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };



  // Derived Title
  const getPlanName = (id: string | null) => {
    switch (id) {
      case "presentiel-global": return "Cours en Présentiel";
      case "tajwid_intensif": return "Tajwid intensif · adulte";
      case "sciences_islamiques": return "Sciences Islamiques (Distanciel)";
      case "arabe_coran_junior": return "Arabe & Coran Junior";
      case "pack_accompagnement": return "Pack Accompagnement";
      case "tajwid_standard": return audienceParam === "enfant" ? "Tajwid enfant" : "Tajwid adulte";
      case "sciences_du_coran": return "Sciences du Coran (Distanciel)";
      case "sciences_hadith": return "Sciences du Hadith (Distanciel)";
      case "memoriser_coran": return "Mémorisation du Coran (Distanciel)";
      case "as_sirah": return "Sîrah An-Nabawiyya (Distanciel)";
      case "al_aqida": return "Al-Aqîda (Distanciel)";
      case "fiqh_malikite": return "Fiqh Mâlikite (Distanciel)";
      case "arabe_adulte": return "Arabe adulte";
      case "tarbiya_islamiya": return "Tarbiya Islamiya (Distanciel)";
      case "spiritualite_islam": return "Spiritualité Musulmane (Distanciel)";
      case "correction_fatiha": return "Correction al Fatiha (Distanciel)";
      case "cours_particuliers": return "Cours Particuliers (Distanciel)";
      // Nouveaux plans
      case "enfant-mercredi-presentiel": return "Arabe & Coran Enfant (Mercredi)";
      case "enfant-samedi-presentiel": return "Arabe & Coran Enfant (Samedi)";
      case "enfant-dimanche-presentiel": return "Arabe & Coran Enfant (Dimanche)";
      case "femme-debutante-presentiel": return "Arabe & Tajwid Femme Débutante (Présentiel)";
      case "femme-intermediaire-presentiel": return "Arabe & Tajwid Femme Intermédiaire (Présentiel)";
      case "tajwid_enfant_distance": return "Tajwid enfant";
      case "arabe_enfant_distance": return "Arabe enfant";
      case "formation_enseignante_tajwid": return "Formation Enseignant Tajwid";
      case "formation_enseignante_tarbya": return "Formation Enseignant Tarbya";
      default: return "";
    }
  };

  const getLevelLabel = (lvl: string | null) => {
    if (!lvl) return "";
    switch (lvl.toLowerCase()) {
      case "maternel_1": return "Préparatoire 1ère année";
      case "maternel_2": return "Préparatoire 2ème année";
      case "elementaire_1": return "Élémentaire Débutant 1";
      case "elementaire_1_plus": return "Élémentaire 1+";
      case "elementaire_2": return "Élémentaire 2";
      case "elementaire_2_plus": return "Élémentaire 2+";
      case "elementaire_3": return "Élémentaire 3 et 3+";
      case "elementaire_4": return "Élémentaire 4";
      case "femme_debutante": return "🧕 Femme Débutante";
      case "femme_intermediaire": return "🧕 Femme Intermédiaire";
      default: return lvl;
    }
  };

  const levelLabel = selectedClass ? selectedClass.niveau : getLevelLabel(level);
  const planNameBase = levelLabel ? levelLabel : getPlanName(originalPlanId || planId);
  const slotSuffix = slot ? ` (${slot.charAt(0).toUpperCase() + slot.slice(1)})` : "";
  const planName = slot && (planNameBase || "").toLowerCase().includes(slot.toLowerCase())
    ? (planNameBase || "")
    : (planNameBase || "") + slotSuffix;
  const recapAudience = (() => {
    const id = (originalPlanId || planId || "").toLowerCase();
    if (audienceParam === "enfant" || id.includes("enfant") || id === "tarbiya_islamiya" || id === "arabe_coran_junior") return "Enfant";
    if (id === "cours_particuliers") return "Adulte et enfant";
    return "Adulte";
  })();

  return (
    <div className="max-w-4xl mx-auto">
      {/* Title */}
      <h1 className="text-center text-4xl font-black text-[#101828] mb-10 tracking-tight">
        Rejoignez l'institut.
      </h1>

      {/* Main Container */}
      <div
        ref={formContainerRef}
        className="relative z-10 bg-white rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100 p-4 sm:p-8 md:p-12 scroll-mt-24"
      >

        {/* Progress Bar */}
        <div className="flex items-center justify-between mb-16 relative">
          <div className="absolute top-4 left-0 w-full h-[2px] bg-gray-100 -z-10"></div>

          {/* Step 1 */}
          <div className="flex flex-col items-center gap-2 bg-white px-2 cursor-pointer" onClick={() => setStep(1)}>
            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm shadow-md transition-all ${step >= 1 ? "bg-ishes-blue text-white" : "bg-gray-100 text-gray-400"
              }`}>
              1
            </div>
            <span className={`text-[10px] font-black tracking-widest uppercase transition-all ${step >= 1 ? "text-ishes-blue" : "text-gray-400"
              }`}>Infos</span>
          </div>

          {/* Step 2 */}
          <div className="flex flex-col items-center gap-2 bg-white px-2 cursor-pointer" onClick={() => { if (step > 2) setStep(2) }}>
            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm transition-all ${step >= 2 ? "bg-ishes-blue text-white shadow-md" : "bg-gray-100 text-gray-400"
              }`}>
              2
            </div>
            <span className={`text-[10px] font-bold tracking-widest uppercase transition-all ${step >= 2 ? "text-ishes-blue" : "text-gray-400"
              }`}>Cours</span>
          </div>

          {/* Step 3 */}
          <div className="flex flex-col items-center gap-2 bg-white px-2 cursor-pointer" onClick={() => { if (step > 3) setStep(3) }}>
            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm transition-all ${step >= 3 ? "bg-ishes-blue text-white shadow-md" : "bg-gray-100 text-gray-400"
              }`}>
              3
            </div>
            <span className={`text-[10px] font-bold tracking-widest uppercase transition-all ${step >= 3 ? "text-ishes-blue" : "text-gray-400"
              }`}>Important</span>
          </div>

          {/* Step 4 */}
          <div className="flex flex-col items-center gap-2 bg-white px-2">
            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm transition-all ${step >= 4 ? "bg-ishes-blue text-white shadow-md" : "bg-gray-100 text-gray-400"
              }`}>
              4
            </div>
            <span className={`text-[10px] font-bold tracking-widest uppercase transition-all ${step >= 4 ? "text-ishes-blue" : "text-gray-400"
              }`}>Paiement</span>
          </div>
        </div>

        {/* Selected Plan Banner (if a plan was passed via URL) */}
        {planName && (
          <div className="mb-10 bg-green-50 border border-green-100 rounded-xl p-4 flex items-center justify-between">
            <div className="text-sm">
              <span className="text-green-600 font-bold uppercase text-[10px] tracking-wider block mb-1">Formation sélectionnée</span>
              <span className="text-gray-900 font-black">{planName}</span>
            </div>
            <Link href="/program" className="text-xs font-bold text-green-700 hover:text-green-800 underline">Modifier</Link>
          </div>
        )}

        {/* Form Content */}
        <div>
          {step === 1 && (
            <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }}>
              <h2 className="text-2xl font-black text-[#101828] mb-8">Vos informations</h2>

              {/* Registration Type Selection - Only show if not already forced */}
              {!(isForcedChild || isForcedSelf) && (
                <div className="flex flex-col sm:flex-row gap-4 mb-10">
                  <button
                    onClick={() => setRegistrationType("self")}
                    className={`flex-1 py-4 px-6 rounded-2xl border-2 transition-all font-bold text-sm flex items-center justify-center gap-3 ${registrationType === "self"
                      ? "border-ishes-blue bg-ishes-blue/5 text-ishes-blue"
                      : "border-gray-100 bg-white text-gray-400 hover:border-gray-200"
                      }`}
                  >
                    <span className="text-xl">🙋‍♂️</span> Je souhaite m'inscrire
                  </button>
                  <button
                    onClick={() => setRegistrationType("child")}
                    className={`flex-1 py-4 px-6 rounded-2xl border-2 transition-all font-bold text-sm flex items-center justify-center gap-3 ${registrationType === "child"
                      ? "border-ishes-blue bg-ishes-blue/5 text-ishes-blue"
                      : "border-gray-100 bg-white text-gray-400 hover:border-gray-200"
                      }`}
                  >
                    <span className="text-xl">👶</span> Inscrire mon enfant
                  </button>
                </div>
              )}

              {/* Force Child title if forced */}
              {isForcedChild && (
                <div className="mb-8 p-4 bg-green-50 rounded-2xl border border-green-100">
                  <h3 className="text-sm font-black text-green-700 uppercase tracking-widest flex items-center gap-2">
                    <span>👶</span> INSCRIPTION ENFANT (SCOLARITÉ)
                  </h3>
                </div>
              )}

              <div className="space-y-6">
                {registrationType === 'child' ? (
                  <div className="space-y-8">
                    {childrenList.map((child, index) => (
                      <div key={index} className="p-6 bg-gray-50 border border-gray-100 rounded-3xl space-y-6 relative">
                        {childrenList.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setChildrenList(prev => prev.filter((_, i) => i !== index))}
                            className="absolute top-6 right-6 text-[10px] font-black text-red-500 hover:text-red-700 uppercase tracking-widest bg-white px-3 py-1.5 rounded-full border border-gray-200 shadow-sm transition-all hover:border-red-200 hover:bg-red-50/50"
                          >
                            Supprimer
                          </button>
                        )}
                        <h3 className="text-xs font-black text-ishes-blue uppercase tracking-widest flex items-center gap-2">
                          <span>👶</span> ENFANT N°{index + 1}
                        </h3>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          {/* Prenom */}
                          <div className="space-y-2">
                            <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                              <span className="w-3 h-3 border border-gray-400 rounded-full flex items-center justify-center text-[7px]">👤</span>
                              Prénom de l'enfant *
                            </label>
                            <input
                              type="text"
                              value={child.prenom}
                              onChange={(e) => handleChildInputChange(index, 'prenom', e.target.value)}
                              placeholder="Prénom"
                              className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                              required
                            />
                          </div>

                          {/* Nom */}
                          <div className="space-y-2">
                            <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                              <span className="w-3 h-3 border border-gray-400 rounded-full flex items-center justify-center text-[7px]">👤</span>
                              Nom de l'enfant *
                            </label>
                            <input
                              type="text"
                              value={child.nom}
                              onChange={(e) => handleChildInputChange(index, 'nom', e.target.value)}
                              placeholder="Nom"
                              className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                              required
                            />
                          </div>
                        </div>

                        {/* Niveau / Créneau */}
                        {planId === 'presentiel-global' && (() => {
                          const slotVal = child.slot || (slot ? slot.toLowerCase() : "");
                          const childHoraires = PRESENTIEL_CLASSES.filter((c) =>
                            c.planId === 'presentiel-global' &&
                            c.audience === 'enfant' &&
                            c.slotKey === slotVal.toLowerCase() &&
                            c.niveauKey === child.niveau
                          );
                          const idsForChildDay = (day: string) => PRESENTIEL_CLASSES
                            .filter((c) =>
                              c.planId === 'presentiel-global' &&
                              c.audience === 'enfant' &&
                              c.slotKey === day
                            )
                            .map((c) => c.id);
                          const childDayFull = Boolean(slotVal) && areClassesAllFull(slotsStatus, idsForChildDay(slotVal.toLowerCase()));
                          const uniqueChildLevels: PresentielClass[] = [];
                          const seenChildLevels = new Set<string>();
                          if (slotVal) {
                            PRESENTIEL_CLASSES.filter((c) =>
                              c.planId === 'presentiel-global' &&
                              c.audience === 'enfant' &&
                              c.slotKey === slotVal.toLowerCase()
                            ).forEach((c) => {
                              if (!seenChildLevels.has(c.niveauKey)) {
                                seenChildLevels.add(c.niveauKey);
                                uniqueChildLevels.push(c);
                              }
                            });
                          }
                          return (
                            <div className="flex flex-col gap-6 md:col-span-2">
                              {/* Jour select */}
                              <div className="space-y-2">
                                <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                                  <span>📅</span> Jour souhaité *
                                </label>
                                {slot ? (
                                  <div className={cn(
                                    "w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl text-sm font-semibold",
                                    childDayFull
                                      ? "bg-red-50 border-2 border-red-500 text-red-950"
                                      : "bg-gray-50 border border-gray-200 text-gray-500",
                                  )}>
                                    <span className="capitalize">{slotVal || slot}</span>
                                    {childDayFull && (
                                      <span className="shrink-0 rounded-md bg-red-600 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-white">
                                        Complet
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <PresentielChoicePicker
                                    layout="inline"
                                    options={[
                                      { value: "mercredi", label: "Mercredi", full: areClassesAllFull(slotsStatus, idsForChildDay("mercredi")) },
                                      { value: "samedi", label: "Samedi", full: areClassesAllFull(slotsStatus, idsForChildDay("samedi")) },
                                      { value: "dimanche", label: "Dimanche", full: areClassesAllFull(slotsStatus, idsForChildDay("dimanche")) },
                                    ]}
                                    value={slotVal}
                                    onChange={(day) => handleChildInputChange(index, "slot", day)}
                                    lockedPlaceholder="— Choisir un jour —"
                                  />
                                )}
                              </div>

                              {/* Niveau select */}
                              <div className="space-y-2 relative">
                                <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                                  <span className="w-3 h-3 border border-gray-400 rounded-sm flex items-center justify-center text-[7px]">📖</span>
                                  Niveau de l'élève *
                                </label>
                                <div className="relative">
                                  <PresentielChoicePicker
                                    options={uniqueChildLevels.map((c) => {
                                      const ids = PRESENTIEL_CLASSES
                                        .filter((x) =>
                                          x.planId === 'presentiel-global' &&
                                          x.audience === 'enfant' &&
                                          x.slotKey === slotVal.toLowerCase() &&
                                          x.niveauKey === c.niveauKey
                                        )
                                        .map((x) => x.id);
                                      return {
                                        value: c.niveauKey,
                                        label: `${c.niveau} (${c.ageCondition})`,
                                        full: areClassesAllFull(slotsStatus, ids),
                                      };
                                    })}
                                    value={child.niveau}
                                    onChange={(niveau) => handleChildInputChange(index, "niveau", niveau)}
                                    disabled={!slotVal}
                                    lockedPlaceholder="— Choisir d'abord le jour —"
                                    emptyPlaceholder="— Choisir un niveau —"
                                  />
                                  {!slotVal && (
                                    <div
                                      className="absolute inset-0 z-10 cursor-not-allowed"
                                      onClick={() => setShowChildNiveauError(prev => ({ ...prev, [index]: true }))}
                                    />
                                  )}
                                </div>
                                {showChildNiveauError[index] && !slotVal && (
                                  <p className="text-red-500 text-[10px] mt-1 animate-pulse font-medium">Veuillez d'abord sélectionner le jour souhaité.</p>
                                )}
                              </div>

                              {/* Horaire select */}
                              <div className={cn(
                                "space-y-2 relative rounded-2xl transition-all",
                                child.niveau && !child.classId && "ring-2 ring-amber-400 ring-offset-2 bg-amber-50/40 p-3 -m-1",
                              )}>
                                <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                                  <span>⏰</span> Horaire disponible *
                                  {child.niveau && !child.classId && (
                                    <span className="normal-case tracking-normal text-amber-700 font-black text-[10px]">
                                      — à choisir pour continuer
                                    </span>
                                  )}
                                </label>
                                <div className="relative">
                                  <PresentielHorairePicker
                                    options={childHoraires.map((c) => ({ id: c.id, label: c.horaire }))}
                                    slotsStatus={slotsStatus}
                                    value={child.classId}
                                    onChange={(classId) => handleChildInputChange(index, 'classId', classId)}
                                    disabled={!child.niveau}
                                    lockedPlaceholder="— Choisir d'abord le niveau —"
                                  />
                                  {!child.niveau && (
                                    <div
                                      className="absolute inset-0 z-10 cursor-not-allowed"
                                      onClick={() => setShowChildHoraireError(prev => ({ ...prev, [index]: true }))}
                                    />
                                  )}
                                </div>
                                {showChildHoraireError[index] && !child.niveau && (
                                  <p className="text-red-500 text-[10px] mt-1 animate-pulse font-medium">Veuillez d'abord sélectionner le niveau de l'élève.</p>
                                )}
                                {child.niveau && !child.classId && (
                                  <p className="text-amber-800 text-xs mt-1 font-semibold">
                                    Sélectionnez Matin ou Après-midi pour débloquer le bouton Continuer.
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })()}

                        {(planId === 'arabe_enfant_distance' || planId === 'tajwid_enfant_distance' || planId === 'tarbiya_islamiya') && (() => {
                          const distancePlanId = planId;
                          return (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:col-span-2">
                              {/* Niveau select */}
                              <div className="space-y-2 relative">
                                <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                                  <span className="w-3 h-3 border border-gray-400 rounded-sm flex items-center justify-center text-[7px]">📖</span>
                                  Niveau de l'élève *
                                </label>
                                <div className="relative">
                                  <select
                                    value={child.classId}
                                    onChange={(e) => {
                                      const classId = e.target.value;
                                      const selected = DISTANCE_CLASSES.find(c => c.id.toString() === classId);
                                      if (selected) {
                                        handleChildInputChange(index, 'classId', classId);
                                        handleChildInputChange(index, 'niveau', selected.niveauKey);
                                        handleChildInputChange(index, 'slot', selected.slotKey);
                                        handleChildInputChange(index, 'horaire', selected.horaire);
                                      } else {
                                        handleChildInputChange(index, 'classId', '');
                                        handleChildInputChange(index, 'niveau', '');
                                      }
                                    }}
                                    className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium text-gray-700 appearance-none bg-[url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22292.4%22%20height%3D%22292.4%22%3E%3Cpath%20fill%3D%22%23131313%22%20d%3D%22M287%2069.4a17.6%2017.6%200%200%200-13-5.4H18.4c-5%200-9.3%201.8-12.9%205.4A17.6%2017.6%200%200%200%200%2082.2c0%205%201.8%209.3%205.4%2012.9l128%20127.9c3.6%203.6%207.8%205.4%2012.8%205.4s9.2-1.8%2012.8-5.4L287%2095c3.5-3.5%205.4-7.8%205.4-12.8%200-5-1.9-9.2-5.5-12.8z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:10px_10px] bg-no-repeat bg-[position:right_1rem_center]"
                                  >
                                    <option value="">— Choisir un niveau —</option>
                                    {DISTANCE_CLASSES.filter(c => c.planId === distancePlanId).map(c => (
                                      <option key={c.id} value={c.id.toString()}>
                                        {c.niveau} ({c.horaire})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => setChildrenList([...childrenList, { prenom: "", nom: "", niveau: "", slot: childrenList[0]?.slot || (slot ? slot.toLowerCase() : ""), horaire: "", classId: "" }])}
                      className="w-full py-4 px-6 border-2 border-dashed border-gray-200 rounded-2xl text-xs font-black text-ishes-blue hover:border-ishes-blue hover:bg-ishes-blue/5 transition-all flex items-center justify-center gap-2 uppercase tracking-widest shadow-sm"
                    >
                      <span>➕</span> <span>Inscrire un autre enfant <span className="whitespace-nowrap">(−50 €)</span></span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Prenom */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                        <span className="w-3 h-3 border border-gray-400 rounded-full flex items-center justify-center text-[7px]">👤</span>
                        Prénom *
                      </label>
                      <input
                        type="text"
                        name="prenom"
                        value={formData.prenom}
                        onChange={handleInputChange}
                        placeholder="Mohamed"
                        className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                        required
                      />
                    </div>

                    {/* Nom */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                        <span className="w-3 h-3 border border-gray-400 rounded-full flex items-center justify-center text-[7px]">👤</span>
                        Nom *
                      </label>
                      <input
                        type="text"
                        name="nom"
                        value={formData.nom}
                        onChange={handleInputChange}
                        placeholder="Dubair"
                        className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                        required
                      />
                    </div>

                    {/* Niveau / Créneau */}
                    {showsAdultPresentielPicker && (() => {
                      const slotVal = formData.slot || (slot ? slot.toLowerCase() : "");
                      const adultHoraires = PRESENTIEL_CLASSES.filter((c) =>
                        c.planId === 'presentiel-global' &&
                        c.audience === 'adulte' &&
                        c.type === 'femme' &&
                        c.slotKey === slotVal.toLowerCase() &&
                        c.niveauKey === formData.niveau
                      );
                      const idsForAdultDay = (day: string) => PRESENTIEL_CLASSES
                        .filter((c) =>
                          c.planId === 'presentiel-global' &&
                          c.audience === 'adulte' &&
                          c.type === 'femme' &&
                          c.slotKey === day
                        )
                        .map((c) => c.id);
                      const adultDayFull = Boolean(slotVal) && areClassesAllFull(slotsStatus, idsForAdultDay(slotVal.toLowerCase()));
                      const uniqueAdultLevels: PresentielClass[] = [];
                      const seenAdultLevels = new Set<string>();
                      if (slotVal) {
                        PRESENTIEL_CLASSES.filter((c) =>
                          c.planId === 'presentiel-global' &&
                          c.audience === 'adulte' &&
                          c.type === 'femme' &&
                          c.slotKey === slotVal.toLowerCase()
                        ).forEach((c) => {
                          if (!seenAdultLevels.has(c.niveauKey)) {
                            seenAdultLevels.add(c.niveauKey);
                            uniqueAdultLevels.push(c);
                          }
                        });
                      }
                      const dayLocked = Boolean(slot) || isFemmePresentielPlan;
                      return (
                        <div className="flex flex-col gap-6 md:col-span-2">
                          {/* Jour select */}
                          <div className="space-y-2">
                            <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                              <span>📅</span> Jour souhaité *
                            </label>
                            {dayLocked ? (
                              <div className={cn(
                                "w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl text-sm font-semibold",
                                adultDayFull
                                  ? "bg-red-50 border-2 border-red-500 text-red-950"
                                  : "bg-gray-50 border border-gray-200 text-gray-500",
                              )}>
                                <span className="capitalize">{slotVal || slot}</span>
                                {adultDayFull && (
                                  <span className="shrink-0 rounded-md bg-red-600 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-white">
                                    Complet
                                  </span>
                                )}
                              </div>
                            ) : (
                              <PresentielChoicePicker
                                layout="inline"
                                options={[
                                  { value: "samedi", label: "Samedi", full: areClassesAllFull(slotsStatus, idsForAdultDay("samedi")) },
                                  { value: "dimanche", label: "Dimanche", full: areClassesAllFull(slotsStatus, idsForAdultDay("dimanche")) },
                                ]}
                                value={slotVal}
                                onChange={(day) => handleInputChange({
                                  target: { name: "slot", value: day },
                                } as ChangeEvent<HTMLSelectElement>)}
                                lockedPlaceholder="— Choisir un jour —"
                              />
                            )}
                          </div>

                          {/* Niveau select */}
                          <div className="space-y-2 relative">
                            <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                              <span className="w-3 h-3 border border-gray-400 rounded-sm flex items-center justify-center text-[7px]">📖</span>
                              Niveau Actuel *
                            </label>
                            <div className="relative">
                              <PresentielChoicePicker
                                options={uniqueAdultLevels.map((c) => ({
                                  value: c.niveauKey,
                                  label: c.niveauKey === "femme_debutante" ? "Femme Débutante" : "Femme Intermédiaire",
                                  full: isClassFull(slotsStatus, c.id),
                                }))}
                                value={formData.niveau}
                                onChange={(niveau) => handleInputChange({
                                  target: { name: "niveau", value: niveau },
                                } as ChangeEvent<HTMLSelectElement>)}
                                disabled={!slotVal}
                                lockedPlaceholder="— Choisir d'abord le jour —"
                                emptyPlaceholder="— Choisir un niveau —"
                              />
                              {!slotVal && (
                                <div
                                  className="absolute inset-0 z-10 cursor-not-allowed"
                                  onClick={() => setShowAdultNiveauError(true)}
                                />
                              )}
                            </div>
                            {showAdultNiveauError && !slotVal && (
                              <p className="text-red-500 text-[10px] mt-1 animate-pulse font-medium">Veuillez d'abord sélectionner le jour souhaité.</p>
                            )}
                          </div>

                          {/* Option / Horaire select */}
                          <div className="space-y-2 relative">
                            <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                              <span>⏰</span> Horaire disponible *
                            </label>
                            <div className="relative">
                              <PresentielHorairePicker
                                options={adultHoraires.map((c) => ({
                                  id: c.id,
                                  label: `${c.niveau.replace("Femme débutante ", "").replace("Femme intermédiaire ", "")} (${c.horaire})`,
                                }))}
                                slotsStatus={slotsStatus}
                                value={formData.classId}
                                onChange={(classId) => handleInputChange({
                                  target: { name: 'classId', value: classId },
                                } as ChangeEvent<HTMLSelectElement>)}
                                disabled={!formData.niveau}
                                lockedPlaceholder="— Choisir d'abord le niveau —"
                              />
                              {!formData.niveau && (
                                <div
                                  className="absolute inset-0 z-10 cursor-not-allowed"
                                  onClick={() => setShowAdultHoraireError(true)}
                                />
                              )}
                            </div>
                            {showAdultHoraireError && !formData.niveau && (
                              <p className="text-red-500 text-[10px] mt-1 animate-pulse font-medium">Veuillez d'abord sélectionner le niveau.</p>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
                {/* Informations du parent / représentant (SI ENFANT) */}
                {registrationType === 'child' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-gray-100">
                    <div className="md:col-span-2">
                      <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-2">Informations du parent / représentant</h3>
                    </div>
                    {/* Prenom Représentant */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-bold tracking-widest text-gray-500 uppercase">
                        Prénom du représentant *
                      </label>
                      <input
                        type="text"
                        name="parentPrenom"
                        value={formData.parentPrenom}
                        onChange={handleInputChange}
                        placeholder="Prénom"
                        className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                        required
                      />
                    </div>
                    {/* Nom Représentant */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-bold tracking-widest text-gray-500 uppercase">
                        Nom du représentant *
                      </label>
                      <input
                        type="text"
                        name="parentNom"
                        value={formData.parentNom}
                        onChange={handleInputChange}
                        placeholder="Nom"
                        className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                        required
                      />
                    </div>
                  </div>
                )}

                {/* Email */}
                <div className="space-y-2">
                  <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                    <span className="w-3 h-3 border border-gray-400 rounded flex items-center justify-center text-[7px]">✉️</span>
                    {registrationType === 'self' ? 'Adresse Email *' : 'Email du responsable *'}
                  </label>
                  <input
                    type="email"
                    name="email"
                    value={formData.email}
                    onChange={handleInputChange}
                    placeholder="vous@exemple.fr"
                    className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-medium"
                    required
                  />
                  <div className="flex gap-2.5 p-3.5 bg-amber-50/70 border border-amber-100 rounded-2xl mt-2 select-none">
                    <span className="text-amber-600 text-xs shrink-0 mt-0.5">💡</span>
                    <p className="text-[11px] text-amber-800/90 font-medium leading-relaxed">
                      <strong>Famille / Multi-inscriptions :</strong> Si vous avez déjà inscrit un enfant ou si vous avez déjà un compte, vous devez obligatoirement utiliser la <strong>même adresse e-mail</strong>. Vos enfants seront alors automatiquement regroupés sur votre unique tableau de bord.
                    </p>
                  </div>
                </div>

                {/* Telephone */}
                <div className="space-y-2">
                  <label className="text-[11px] font-bold tracking-widest text-gray-500 flex items-center gap-2 uppercase">
                    <span className="w-3 h-3 border border-gray-400 rounded-full flex items-center justify-center text-[7px]">📞</span>
                    {registrationType === 'self' ? 'Téléphone *' : 'Téléphone du responsable *'}
                  </label>
                  <PhoneInput
                    defaultCountry="FR"
                    limitMaxLength={true}
                    placeholder="06 XX XX XX XX"
                    value={formData.telephone}
                    onChange={(value?: string) => {
                      let val = value || "";
                      if (val.startsWith("+33") && val.length > 12) {
                        val = val.slice(0, 12);
                      }
                      setFormData(prev => ({ ...prev, telephone: val }));
                    }}
                    className="w-full px-4 py-3.5 bg-white border border-gray-200 rounded-xl focus-within:ring-2 focus-within:ring-[#008953]/20 focus-within:border-ishes-blue transition-all text-sm font-medium"
                  />
                </div>

                {/* Submit Button */}
                {step1BlockReason && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 font-medium leading-relaxed">
                    {step1BlockReason}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (step1BlockReason?.toLowerCase().includes('horaire')) {
                      setShowHorairePopup(true);
                      return;
                    }
                    if (isStep1ContinueDisabled) return;
                    nextStep();
                  }}
                  disabled={isStep1ContinueDisabled && !step1BlockReason?.toLowerCase().includes('horaire')}
                  className="w-full bg-ishes-blue hover:bg-[#007044] disabled:bg-gray-200 text-white font-bold text-lg py-5 rounded-xl shadow-md transition-all flex items-center justify-center gap-2"
                >
                  Continuer <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            </motion.div>
          )}


          {step === 2 && (
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="py-6">
              <h2 className="text-xl sm:text-2xl font-black text-[#101828] text-center mb-6 sm:mb-8">Récapitulatif de votre programme</h2>

              {/* Recap Card */}
              <div className="bg-white rounded-2xl border border-[#e7e2d8] max-w-xl mx-auto mb-8 overflow-hidden">
                <div className="flex flex-col gap-4 px-4 py-5 sm:flex-row sm:items-center sm:px-6">
                  <div className="flex items-start gap-3 sm:gap-4 min-w-0 flex-1">
                    <div className="w-11 h-11 rounded-xl bg-ishes-blue text-white flex items-center justify-center shrink-0">
                      <BookOpen className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ishes-gold mb-1">Votre cursus choisi</p>
                      <h3 className="text-base sm:text-lg font-black text-[#101828] leading-snug break-words">
                        {((planId === 'presentiel-global' && planName?.toLowerCase().includes('débutant') && planName?.toLowerCase().includes('arabe') && planName?.toLowerCase().includes('tajwid')) || planId === 'femme_debutante_presentiel' || planId === 'femme-debutante-presentiel' || planId === 'debutante_presentiel') ? 'Arabe et Tajwid · adulte débutante'
                        : ((planId === 'presentiel-global' && planName?.toLowerCase().includes('interm') && planName?.toLowerCase().includes('arabe') && planName?.toLowerCase().includes('tajwid')) || planId === 'femme_intermediaire_presentiel' || planId === 'femme-intermediaire-presentiel' || planId === 'intermediaire_presentiel') ? 'Arabe et Tajwid · adulte, 2e année'
                        : (getPlanName(originalPlanId || planId) || planName || "Votre formation")}
                      </h3>
                      <p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[#6e5730]">{recapAudience}</p>
                      <p className="text-sm text-[#344054] font-medium mt-1 leading-relaxed">
                        {PROGRAMS_DATA[planId || ""]?.duration || PROGRAMS_DATA[(planId || "").replace(/-/g, "_")]?.duration || "Selon programme"}
                        {" · "}
                        {(planId || "").includes("presentiel") || planId === "presentiel-global" || (planId === "tajwid_standard" && audienceParam === "enfant") ? "Présentiel" : "À distance"}
                        {levelLabel && !/femme/i.test(levelLabel) ? ` · ${levelLabel.replace("🧕 ", "")}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between border-t border-[#e7e2d8] pt-3 sm:border-0 sm:pt-0 sm:shrink-0 sm:block">
                    <span className="text-xs font-bold uppercase tracking-[0.14em] text-gray-500 sm:hidden">Tarif</span>
                    {planOffer().discount > 0 ? (
                      <p className="text-lg font-black text-ishes-blue flex items-center gap-2 sm:flex-col sm:items-end sm:gap-0">
                        <s className="text-sm font-bold text-red-500 decoration-red-500 decoration-2">{planStruckPrice()} €</s>
                        <span className={planOffer().current === 0 ? "text-emerald-600" : ""}>{planOffer().current === 0 ? "Offert" : `${planOffer().current} €`}</span>
                      </p>
                    ) : (
                      <p className="text-lg font-black text-ishes-blue">{getBasePriceOfPlan(planId)} €</p>
                    )}
                  </div>
                </div>

                {registrationType === 'child' && (
                  <div className="border-t border-[#e7e2d8] px-5 sm:px-6 pt-4 pb-5">
                    <p className="text-xs font-bold text-gray-400 text-center mb-4">
                      Élèves inscrits (<span className="text-[#101828] font-black">{childrenList.length}</span>) :
                    </p>
                    <div className="space-y-3">
                      {childrenList.map((child, idx) => (
                        <div key={idx} className="bg-white p-4 rounded-2xl border border-gray-100 flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-ishes-blue/10 text-ishes-blue flex items-center justify-center font-black text-xs uppercase">
                              {(child.prenom?.[0] || "") + (child.nom?.[0] || "")}
                            </div>
                            <div>
                              <p className="text-sm font-black text-ishes-dark">{child.prenom} {child.nom}</p>
                              {planId === 'presentiel-global' ? (
                                <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mt-0.5">
                                  {child.slot || PRESENTIEL_CLASSES.find(c => c.id.toString() === child.classId)?.jour || slot || "Jour non défini"} • {PRESENTIEL_CLASSES.find(c => c.id.toString() === child.classId)?.niveau?.replace("Femme débutante ", "") || child.niveau || "Niveau non défini"}
                                  {child.horaire && ` (${child.horaire})`}
                                </p>
                              ) : (
                                <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mt-0.5">
                                  {(() => {
                                    const cls = DISTANCE_CLASSES.find(c => c.id.toString() === child.classId);
                                    if (cls) return `Niveau : ${cls.niveau}${cls.horaire ? ` (${cls.horaire})` : ""}`;
                                    const lbl = getLevelLabel(child.niveau);
                                    return `Niveau : ${lbl && lbl !== child.niveau ? lbl : (child.niveau ? child.niveau.replace(/_/g, " ") : "Non défini")}`;
                                  })()}
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                    {siblingDiscount > 0 && (
                      <p className="text-xs font-bold text-ishes-blue text-center mt-4">
                        Réduction fratrie : −{siblingDiscount} € ({childrenList.length - 1} enfant{childrenList.length > 2 ? 's' : ''} supplémentaire{childrenList.length > 2 ? 's' : ''})
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* SUGGESTION DE FORMATIONS SUPPLEMENTAIRES */}
              <div className="bg-[#fafafa] rounded-2xl p-4 sm:p-5 md:p-6 w-full max-w-xl mx-auto mb-8 text-left border-2 border-ishes-blue/30 shadow-sm">
                <div className="text-center mb-5">
                  <p className="inline-flex items-center gap-1.5 rounded-full bg-ishes-blue/10 px-3 py-1 text-[11px] font-black uppercase tracking-[0.14em] text-ishes-blue">
                    <Plus className="w-3.5 h-3.5" /> Facultatif
                  </p>
                  <h3 className="mt-3 text-lg sm:text-xl font-black text-[#101828] tracking-tight">
                    Ajouter une formation supplémentaire
                  </h3>
                  <p className="text-sm text-[#344054] font-medium mt-2 leading-relaxed">
                    Votre cursus est déjà choisi : <strong>{getPlanName(originalPlanId || planId) || planName}</strong>.
                    Vous n&apos;avez rien à re-sélectionner. Cliquez sur « Ajouter » uniquement si vous souhaitez
                    suivre une <strong>autre</strong> formation en plus, sinon cliquez sur « Continuer ».
                  </p>
                </div>

                <div className="relative mb-6 group">
                  <Search className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2 group-focus-within:text-ishes-blue transition-colors" />
                  <input 
                    type="text"
                    placeholder="Rechercher une formation (ex: Tajwid...)"
                    value={searchCourseQuery}
                    onChange={(e) => setSearchCourseQuery(e.target.value)}
                    className="w-full pl-11 pr-4 py-3.5 bg-gray-50/50 border border-gray-200/80 rounded-2xl text-sm font-medium focus:outline-none focus:border-ishes-blue focus:bg-white focus:ring-4 focus:ring-ishes-blue/10 transition-all placeholder:text-gray-400"
                  />
                </div>

                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1 custom-scrollbar">
                  {distanceCoursesList
                    .filter(c => !isAlreadyChosen(c.id))
                    .filter(c => formationSearchText(c.id, c.title, c.audience, c.detail).includes(searchCourseQuery.toLowerCase()))
                    .map(course => (
                      <div key={course.id} className="bg-white px-4 py-3.5 rounded-xl border border-[#e7e2d8] flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <h4 className="text-sm font-bold text-[#101828] leading-snug break-words">{course.title}</h4>
                          <p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[#6e5730]">{course.audience}</p>
                          <p className="text-xs text-[#667085] font-medium mt-0.5 leading-relaxed">{course.detail}</p>
                        </div>
                        <div className="flex items-center justify-between gap-3 sm:shrink-0">
                          <p className={`text-sm font-bold ${addOnPriceLabel(course) === "Offert" ? "text-emerald-600" : "text-[#101828]"}`}>
                            {addOnPriceLabel(course) === "Offert" && <s className="mr-1.5 text-xs text-red-500 decoration-red-500">{DISTANCIEL_OFFER.packValueEuros} €</s>}
                            {addOnPriceLabel(course)}
                            {course.price != null && course.price > 0 && quoteAddOn(course.id) !== course.price && namedChildren.length > 1 && (
                              <span className="block text-[10px] font-semibold text-gray-500 normal-case">pour {namedChildren.length} enfants</span>
                            )}
                          </p>
                          <button
                            type="button"
                            onClick={() => { if (!isAlreadyChosen(course.id)) setAdditionalCourses((prev) => [...prev, course.id]); }}
                            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg border border-ishes-blue text-ishes-blue text-xs font-bold hover:bg-ishes-blue hover:text-white transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" /> Ajouter
                          </button>
                        </div>
                      </div>
                    ))}
                  
                  {distanceCoursesList.filter(c => formationSearchText(c.id, c.title, c.audience, c.detail).includes(searchCourseQuery.toLowerCase()) && !isAlreadyChosen(c.id)).length === 0 && (
                    <div className="text-center py-8 bg-gray-50/50 rounded-2xl border border-dashed border-gray-200">
                      <p className="text-xs text-gray-400 font-medium">Aucune formation trouvée.</p>
                    </div>
                  )}
                </div>

                {additionalCourses.length > 0 && (
                  <div className="mt-8 pt-6 border-t border-gray-100">
                    <h4 className="text-xs font-black text-ishes-blue uppercase tracking-[0.14em] mb-3 text-center">Formations supplémentaires ajoutées ({additionalCourses.length})</h4>
                    <div className="space-y-2">
                      {additionalCourses.map(id => {
                        const course = distanceCoursesList.find(c => c.id === id);
                        if (!course) return null;
                        const priceLabel = addOnPriceLabel(course);

                        return (
                          <div key={id} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between bg-white px-4 py-3 rounded-xl border border-[#e7e2d8]">
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-[#101828] leading-snug break-words">{course.title}</p>
                              <p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[#6e5730]">{course.audience}</p>
                              <p className="text-xs text-[#667085] font-medium mt-0.5 leading-relaxed">{course.detail}</p>
                            </div>
                            <div className="flex items-center justify-between gap-3 sm:shrink-0">
                              <span className={`text-sm font-bold ${priceLabel === "Offert" ? "text-emerald-600" : "text-ishes-blue"}`}>{priceLabel === "Offert" && <s className="mr-1.5 text-xs text-red-500 decoration-red-500">{DISTANCIEL_OFFER.packValueEuros} €</s>}{priceLabel.startsWith("Sur") || priceLabel === "Gratuit" || priceLabel === "Offert" ? priceLabel : `+${priceLabel}`}</span>
                              <button type="button" onClick={() => setAdditionalCourses((prev) => prev.filter((c) => c !== id))} className="text-gray-400 hover:text-red-600 transition-colors p-1" aria-label={`Retirer ${course.title}`}>
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>


              {/* Action Buttons */}
              <div className="w-full flex flex-col-reverse md:flex-row gap-3 md:gap-4 max-w-xl mx-auto">
                <button
                  onClick={prevStep}
                  className="flex-1 bg-white border-2 border-gray-100 text-gray-500 py-4 rounded-2xl font-black uppercase tracking-widest text-xs hover:border-gray-300 transition-all"
                >
                  ← Retour
                </button>
                <button
                  onClick={nextStep}
                  className="flex-[2] bg-ishes-blue text-white py-4 rounded-2xl font-black uppercase tracking-widest text-xs hover:bg-[#007044] transition-all flex items-center justify-center gap-3 shadow-xl shadow-ishes-blue/20"
                >
                  Continuer <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          )}

          {step === 3 && (
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="text-center py-8">
              <div className="mb-10">
                <div className="w-24 h-24 bg-green-50 text-ishes-blue rounded-full flex items-center justify-center mx-auto mb-6 border-4 border-green-100">
                  <CheckCircle2 className="w-12 h-12" />
                </div>
                <h2 className="text-3xl font-black text-ishes-blue mb-4 tracking-tight">Dernière étape !</h2>
                <p className="text-gray-500 font-medium max-w-lg mx-auto leading-relaxed">
                  Votre inscription pour <span className="text-ishes-dark font-bold">{planName}</span> est presque terminée.
                  Utilisez votre email <span className="text-ishes-blue font-bold">{formData.email}</span> pour finaliser la création de votre compte.
                </p>
              </div>

              <div className="bg-gray-50 rounded-3xl p-4 sm:p-8 border border-gray-100 mb-10 max-w-md mx-auto text-left">
                <ul className="space-y-3">
                  <li className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block text-sm font-bold text-[#101828] leading-snug break-words">
                        {getPlanName(originalPlanId || planId) || planName || "Votre formation"}
                      </span>
                      <span className="mt-0.5 block text-[11px] font-black uppercase tracking-[0.12em] text-[#6e5730]">{recapAudience}</span>
                    </span>
                    <span className="text-sm font-bold text-[#101828] shrink-0 text-right">
                      {planOffer().discount > 0 && (
                        <s className="block text-xs font-bold text-red-500 decoration-red-500 decoration-2">
                          {(registrationType === "child"
                            ? planStruckPrice() * Math.max(namedChildren.length, 1)
                            : planStruckPrice()
                          ).toLocaleString("fr-FR")} €
                        </s>
                      )}
                      {planOffer().current === 0 ? (
                        <span className="text-emerald-600">Offert</span>
                      ) : (
                        `${(registrationType === "child"
                          ? getBasePriceOfPlan(planId) * Math.max(namedChildren.length, 1)
                          : getBasePriceOfPlan(planId)
                        ).toLocaleString("fr-FR")} €`
                      )}
                    </span>
                  </li>
                  {planOffer().discount > 0 && (
                    <li className="flex items-start justify-between gap-3 text-sm font-bold text-red-600">
                      <span>{planOffer().current === 0 ? "Pack Accompagnement offert" : `${DISTANCIEL_OFFER.label} · formations à distance`}</span>
                      <span className="shrink-0">
                        {planOffer().current === 0
                          ? `jusqu’au 31 décembre 2026`
                          : `−${(planOffer().discount * (registrationType === "child" ? Math.max(namedChildren.length, 1) : 1)).toLocaleString("fr-FR")} € déjà déduits`}
                      </span>
                    </li>
                  )}
                  {additionalCourses.map((id) => {
                    const course = distanceCoursesList.find((c) => c.id === id);
                    if (!course) return null;
                    return (
                      <li key={id} className="flex items-start justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block text-[10px] font-black uppercase tracking-[0.12em] text-ishes-blue">Formation supplémentaire</span>
                          <span className="block text-sm font-bold text-[#101828] leading-snug break-words">{course.title}</span>
                          <span className="mt-0.5 block text-[11px] font-black uppercase tracking-[0.12em] text-[#6e5730]">{course.audience}</span>
                        </span>
                        <span className={`text-sm font-bold shrink-0 ${addOnPriceLabel(course) === "Offert" ? "text-emerald-600" : "text-[#101828]"}`}>{addOnPriceLabel(course) === "Offert" && <s className="mr-1.5 text-xs text-red-500 decoration-red-500">{DISTANCIEL_OFFER.packValueEuros} €</s>}{addOnPriceLabel(course)}</span>
                      </li>
                    );
                  })}
                </ul>
                {siblingDiscount > 0 && (
                  <div className="mt-3 flex justify-between gap-3 text-sm font-bold text-ishes-blue">
                    <span>Réduction fratrie</span>
                    <span>−{siblingDiscount} €</span>
                  </div>
                )}
                {appliedPromo && !isPresentielCart() && (
                  <div className="mt-3 flex justify-between gap-3 text-sm font-bold text-emerald-700">
                    <span>Code promo {appliedPromo.code}</span>
                    <span>−{appliedPromo.discountEuros.toLocaleString("fr-FR")} €</span>
                  </div>
                )}
                {(() => {
                  const payable = Math.max(
                    0,
                    getPrice() - (!isPresentielCart() ? (appliedPromo?.discountEuros || 0) : 0),
                  );
                  return (
                    <div className="mt-4 flex justify-between items-center gap-3 border-t border-gray-200 pt-4 text-sm font-bold text-gray-500 uppercase tracking-widest">
                      <span>Total à régler</span>
                      <span className="text-ishes-dark normal-case tracking-normal text-base">
                        {payable.toLocaleString("fr-FR")} €
                      </span>
                    </div>
                  );
                })()}
                <div className="h-[1px] bg-gray-200 mb-6" />

                {/* Code promo distanciel — masqué quand l'offre distanciel est déjà appliquée (non cumulable) */}
                {getPrice() > 0 && !isPresentielCart() && planOffer().discount <= 0 && (
                  <div className="mb-6 text-left">
                    <label className="text-[10px] font-black tracking-widest text-gray-400 uppercase block mb-2">
                      Code promo
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={promoCodeInput}
                        onChange={(e) => {
                          setPromoCodeInput(e.target.value.toUpperCase());
                          setPromoError(null);
                          if (appliedPromo) setAppliedPromo(null);
                        }}
                        placeholder="Votre code promo"
                        className="flex-1 px-4 py-3 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all text-sm font-bold tracking-wider uppercase"
                      />
                      <button
                        type="button"
                        disabled={promoChecking || !promoCodeInput.trim()}
                        onClick={async () => {
                          setPromoChecking(true);
                          setPromoError(null);
                          try {
                            const res = await fetch("/api/checkout/validate-promo", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                promoCode: promoCodeInput.trim(),
                                planId,
                                amountEuros: getPrice(),
                              }),
                            });
                            const data = await res.json();
                            if (!res.ok) {
                              setAppliedPromo(null);
                              setPromoError(data.error || "Code invalide");
                              return;
                            }
                            setAppliedPromo({
                              code: data.code,
                              discountEuros: Number(data.discountEuros) || 0,
                            });
                          } catch {
                            setPromoError("Impossible de vérifier le code.");
                          } finally {
                            setPromoChecking(false);
                          }
                        }}
                        className="h-[46px] px-5 rounded-xl bg-ishes-blue text-white text-[10px] font-black uppercase tracking-widest disabled:opacity-50"
                      >
                        {promoChecking ? "…" : appliedPromo ? "OK" : "Appliquer"}
                      </button>
                    </div>
                    {activePromo?.code && !appliedPromo && !promoError && (
                      <p className="text-[11px] text-ishes-blue font-semibold mt-2">
                        Offre en cours : −{activePromo.discountEuros} € avec le code {activePromo.code}. Cliquez sur « Appliquer ».
                      </p>
                    )}
                    {promoError && (
                      <p className="text-[11px] text-red-600 font-semibold mt-2">{promoError}</p>
                    )}
                    {appliedPromo && (
                      <p className="text-[11px] text-emerald-700 font-semibold mt-2">
                        Remise −{appliedPromo.discountEuros.toLocaleString("fr-FR")} €
                        {selectedInstallments > 1
                          ? ` répartie sur ${selectedInstallments} mensualités`
                          : ""}
                      </p>
                    )}
                    <div className="h-[1px] bg-gray-200 mt-6 mb-6" />
                  </div>
                )}

                {/* Sélecteur interactive de mensualités */}
                {getPrice() > 0 && (
                  <div className="mb-6 text-left">
                    <label className="text-[10px] font-black tracking-widest text-gray-400 uppercase block mb-3">
                      Option de paiement
                    </label>
                    {(() => {
                      const payable = Math.max(
                        0,
                        getPrice() - (!isPresentielCart() ? (appliedPromo?.discountEuros || 0) : 0),
                      );
                      return (
                    <div className="grid grid-cols-1 gap-2.5">
                      {/* Option 1x */}
                      <button
                        type="button"
                        onClick={() => setSelectedInstallments(1)}
                        className={`w-full p-4 rounded-2xl border-2 text-left transition-all flex justify-between items-center ${selectedInstallments === 1
                            ? "border-ishes-blue bg-ishes-blue/5 text-[#101828]"
                            : "border-gray-100 bg-white hover:border-gray-200 text-gray-600"
                          }`}
                      >
                        <div>
                          <span className="font-bold text-sm block">En 1 fois</span>
                          <span className="text-[10px] text-gray-400 font-medium">Règlement unique sans frais</span>
                        </div>
                        <div className="text-right">
                          <span className="font-bold text-sm text-ishes-blue">{payable.toFixed(2)} €</span>
                        </div>
                      </button>

                      {/* Option 3x */}
                      {payable >= 100 && (
                        <button
                          type="button"
                          onClick={() => setSelectedInstallments(3)}
                          className={`w-full p-4 rounded-2xl border-2 text-left transition-all flex justify-between items-center ${selectedInstallments === 3
                              ? "border-ishes-blue bg-ishes-blue/5 text-[#101828]"
                              : "border-gray-100 bg-white hover:border-gray-200 text-gray-600"
                            }`}
                        >
                          <div>
                            <span className="font-bold text-sm block">En 3 fois</span>
                            <span className="text-[10px] text-gray-400 font-medium">3 mensualités</span>
                          </div>
                          <div className="text-right flex flex-col">
                            <span className="font-bold text-sm text-ishes-blue">{(payable / 3).toFixed(2)} €</span>
                            <span className="text-[9px] text-gray-400 font-medium leading-none mt-0.5">/ mois</span>
                          </div>
                        </button>
                      )}

                      {/* Option 5x */}
                      {payable >= 100 && (
                        <button
                          type="button"
                          onClick={() => setSelectedInstallments(5)}
                          className={`w-full p-4 rounded-2xl border-2 text-left transition-all flex justify-between items-center ${selectedInstallments === 5
                              ? "border-ishes-blue bg-ishes-blue/5 text-[#101828]"
                              : "border-gray-100 bg-white hover:border-gray-200 text-gray-600"
                            }`}
                        >
                          <div>
                            <span className="font-bold text-sm block">En 5 fois</span>
                            <span className="text-[10px] text-gray-400 font-medium">5 mensualités</span>
                          </div>
                          <div className="text-right flex flex-col">
                            <span className="font-bold text-sm text-ishes-blue">{(payable / 5).toFixed(2)} €</span>
                            <span className="text-[9px] text-gray-400 font-medium leading-none mt-0.5">/ mois</span>
                          </div>
                        </button>
                      )}

                      {/* Option 10x (Seulement Présentiel) */}
                      {payable >= 100 && (planId === 'tajwid_standard' || planId === 'presentiel-global' || planId?.includes('presentiel')) && (
                        <button
                          type="button"
                          onClick={() => setSelectedInstallments(10)}
                          className={`w-full p-4 rounded-2xl border-2 text-left transition-all flex justify-between items-center ${selectedInstallments === 10
                              ? "border-ishes-blue bg-ishes-blue/5 text-[#101828]"
                              : "border-gray-100 bg-white hover:border-gray-200 text-gray-600"
                            }`}
                        >
                          <div>
                            <span className="font-bold text-sm block">En 10 fois</span>
                            <span className="text-[10px] text-gray-400 font-medium">10 mensualités (Spécial Présentiel)</span>
                          </div>
                          <div className="text-right flex flex-col">
                            <span className="font-bold text-sm text-ishes-blue">{(payable / 10).toFixed(2)} €</span>
                            <span className="text-[9px] text-gray-400 font-medium leading-none mt-0.5">/ mois</span>
                          </div>
                        </button>
                      )}
                    </div>
                      );
                    })()}
                    <div className="h-[1px] bg-gray-200 mt-6 mb-6" />
                  </div>
                )}

                {registrationType === 'child' && childrenList.length > 1 && (
                  <div className="text-left text-xs font-bold text-gray-500 mb-6 bg-green-50/50 border border-green-100/50 p-4 rounded-xl">
                    <span className="text-ishes-blue">Multi-inscription ({childrenList.length} enfants) :</span>
                    <ul className="mt-2 space-y-1 text-gray-600 font-medium list-disc list-inside">
                      {childrenList.map((c, i) => (
                        <li key={i}>{c.prenom} {c.nom}{i > 0 ? ' (−50 €)' : ''}</li>
                      ))}
                    </ul>
                    <p className="mt-3 text-ishes-blue font-black">Économie : {siblingDiscount} €</p>
                  </div>
                )}
                <div className="bg-blue-50 border border-blue-100 rounded-2xl p-5 mb-6 text-left">
                  <h4 className="text-[10px] font-black text-blue-700 uppercase tracking-widest mb-2 flex items-center gap-2">
                    <Monitor className="w-3.5 h-3.5" /> Accès au logiciel ISHEECOLE
                  </h4>
                  <p className="text-xs text-blue-900 font-medium leading-relaxed">
                    {getPrice() <= 0 ? "Dès la validation de votre inscription" : "Dès la validation de votre paiement"}, vous recevrez un email pour créer votre mot de passe. Votre espace vous permettra de suivre votre scolarité.
                  </p>
                </div>

                <div className="flex items-start gap-3 mb-8 text-left group cursor-pointer" onClick={() => setAcceptedTerms(!acceptedTerms)}>
                  <div className={`mt-0.5 w-5 h-5 shrink-0 rounded border-2 flex items-center justify-center transition-all ${acceptedTerms ? 'bg-ishes-blue border-ishes-blue' : 'border-gray-300 bg-white group-hover:border-ishes-blue'}`}>
                    {acceptedTerms && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}
                  </div>
                  <p className="text-[10px] text-gray-500 font-bold leading-relaxed">
                    J'accepte les <Link href="/cgv" className="text-ishes-blue underline" onClick={(e: MouseEvent<HTMLAnchorElement>) => e.stopPropagation()}>Conditions Générales de Vente</Link> et je reconnais mon droit de rétractation et de remboursement de 14 jours conformément à la loi.
                  </p>
                </div>

                <button
                  onClick={handleCheckout}
                  disabled={loadingCheckout || !acceptedTerms}
                  className="w-full bg-ishes-dark text-white py-4 rounded-xl font-bold uppercase tracking-widest text-xs hover:bg-black transition-all flex items-center justify-center gap-2 shadow-xl shadow-ishes-dark/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {loadingCheckout ? "Redirection..." : getPrice() <= 0 ? "Créer mon compte gratuitement" : "Payer & Créer mon compte"} <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              <button
                onClick={() => setStep(1)}
                className="text-gray-400 font-bold text-xs hover:text-gray-600 underline uppercase tracking-widest"
              >
                Modifier mes informations
              </button>
            </motion.div>
          )}
        </div>

      </div>

      <AnimatePresence>
        {showHorairePopup && (
          <motion.div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowHorairePopup(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="horaire-popup-title"
              className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl border border-gray-100"
              initial={{ opacity: 0, scale: 0.92, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-2xl">
                ⏰
              </div>
              <h3 id="horaire-popup-title" className="text-center text-lg font-black text-[#101828]">
                N&apos;oubliez pas l&apos;horaire
              </h3>
              <p className="mt-2 text-center text-sm font-medium leading-relaxed text-gray-600">
                Sélectionnez <strong>Matin</strong> ou <strong>Après-midi</strong> dans « Horaire disponible »
                pour pouvoir continuer.
              </p>
              <button
                type="button"
                onClick={() => setShowHorairePopup(false)}
                className="mt-6 w-full rounded-xl bg-ishes-blue py-3.5 text-sm font-black uppercase tracking-wider text-white hover:bg-[#007044] transition-colors"
              >
                Compris
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function InscriptionPage() {
  return (
    <div className="min-h-screen bg-[#FAFAFA] font-sans pb-32 pt-32 lg:pt-40 px-4 relative">
      <ArabicBackground />
      <Suspense fallback={
        <div className="max-w-4xl mx-auto text-center py-20 text-gray-500 font-bold">
          Chargement du formulaire d'inscription...
        </div>
      }>
        <InscriptionForm />
      </Suspense>
    </div>
  );
}
