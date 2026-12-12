"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { motion } from "framer-motion";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, MapPin, Monitor, Clock, BookOpen, Users, Award, Star, User, Baby, Search, CalendarDays, Play, Hourglass, Gift } from "lucide-react";
import { PRESENTIEL_CLASSES, FEMME_PRESENTIEL_CLASS_BY_PLAN } from "@/lib/presentiel-data";
import { isPresentielCardFull } from "@/lib/class-availability";
import { applyDistancielOffer, formatEuros, isPackOfferActive, parsePriceEuros } from "@/lib/distanciel-offer";
import { ENFANT_DISTANCE_CARD_IDS, EnfantDistanceCard } from "@/components/vitrine/EnfantDistanceCard";
import { ArabicBackground } from "@/components/ArabicBackground";

type Program = {
  id: string;
  title: string;
  subtitle: string;
  tagText: string;
  tagColor: string;
  durationText: string;
  features: string[];
  price: string;
  priceSub: string;
  originalPrice?: string;
  isRecommended?: boolean;
  type: "presentiel" | "distanciel";
  audience: "adulte" | "enfant";
  day?: string;
  formationId?: string;
  slotId?: string;
  imageUrl?: string;
  keywords?: string[];
};

export const PROGRAMS: Program[] = [
  {
    id: "fiqh_malikite",
    imageUrl: "/images/formations/fiqh-distance-1.png",
    title: "Fiqh Mâlikite",
    subtitle: "Apprendre à pratiquer les actes d'adoration correctement selon l'école Malikite",
    tagText: "DROIT",
    tagColor: "bg-indigo-100 text-indigo-700",
    durationText: "4 mois",
    features: [
      "Pureté & Prière",
      "Jeûne & Zakat",
      "Pèlerinage (Hajj)",
      "Preuves (Dalila)"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "femme-debutante-presentiel",
    formationId: "femme-debutante-presentiel",
    imageUrl: "/images/formations/femme-presentiel-1.jpg",
    title: "🧕 FEMME DEBUTANTE : Arabe + Tajwid",
    subtitle: "Formation en présentiel combinant l'apprentissage de la langue arabe et les règles de Tajwid (pas d'option séparée).",
    tagText: "PRÉSENTIEL",
    tagColor: "bg-ishes-gold/10 text-ishes-gold",
    durationText: "Dimanche matin 9h-12h",
    features: ["Bases de l'Arabe", "Théorie & pratique", "Bases du Tajwid (Coran)", "Diplôme final"],
    price: "649 €",
    priceSub: "/ SESSION",
    type: "presentiel",
    audience: "adulte",
    day: "Dimanche"
  },
  {
    id: "femme-intermediaire-presentiel",
    formationId: "femme-intermediaire-presentiel",
    imageUrl: "/images/formations/presentiel-femme-interlediare-1.png",
    title: "🧕 FEMME INTERMEDIAIRE : Arabe + Tajwid",
    subtitle: "Formation en présentiel combinant le perfectionnement en arabe et la récitation du Tajwid (pas d'option séparée).",
    tagText: "PRÉSENTIEL",
    tagColor: "bg-ishes-gold/10 text-ishes-gold",
    durationText: "Samedi matin 9h-12h",
    features: ["Approfondissement Arabe", "Théorie & pratique", "Maîtrise complète du Tajwid Coran", "Diplôme final"],
    price: "649 €",
    priceSub: "/ SESSION",
    type: "presentiel",
    audience: "adulte",
    day: "Samedi"
  },
  {
    id: "enfant-mercredi-presentiel",
    formationId: "presentiel-global",
    imageUrl: "/images/formations/presentiel-enfants-1.png",
    title: "Scolarité Enfants",
    subtitle: "Mercredi : Arabe, Coran & Tajwid. Pédagogie active pour les 4-15 ans.",
    tagText: "PRÉSENTIEL",
    tagColor: "bg-ishes-gold/10 text-ishes-gold",
    durationText: "Mercredi 13h30-16h30",
    features: ["Enseignement Arabe", "Hifz Coran", "Enseignement Tajwid", "Activités ludiques"],
    price: "480 €",
    priceSub: "/ L'ANNÉE",
    type: "presentiel",
    audience: "enfant",
    day: "Mercredi"
  },
  {
    id: "enfant-samedi-presentiel",
    formationId: "presentiel-global",
    imageUrl: "/images/formations/presentiel-enfants-mercredi.png",
    title: "Scolarité Enfants",
    subtitle: "Samedi : Arabe, Coran & Tajwid. Pédagogie active pour les 4-15 ans.",
    tagText: "PRÉSENTIEL",
    tagColor: "bg-ishes-gold/10 text-ishes-gold",
    durationText: "Samedi 9h-12h ou 13h30-16h30",
    features: ["Enseignement Arabe", "Hifz Coran", "Enseignement Tajwid", "Activités ludiques"],
    price: "480 €",
    priceSub: "/ L'ANNÉE",
    type: "presentiel",
    audience: "enfant",
    day: "Samedi"
  },
  {
    id: "enfant-dimanche-presentiel",
    formationId: "presentiel-global",
    imageUrl: "/images/formations/presentiel-enfants-dimanche.png",
    title: "Scolarité Enfants",
    subtitle: "Dimanche : Arabe, Coran & Tajwid. Pédagogie active pour les 4-15 ans.",
    tagText: "PRÉSENTIEL",
    tagColor: "bg-ishes-gold/10 text-ishes-gold",
    durationText: "Dimanche 9h-12h ou 13h30-16h30",
    features: ["Enseignement Arabe", "Hifz Coran", "Enseignement Tajwid", "Activités ludiques"],
    price: "480 €",
    priceSub: "/ L'ANNÉE",
    type: "presentiel",
    audience: "enfant",
    day: "Dimanche"
  },
  {
    id: "tajwid_standard",
    imageUrl: "/images/formations/tajwid-standar-1.jpg",
    title: "Tajwid Standard",
    subtitle: "Apprendre à lire le Coran avec les règles de Tajwid. Cursus sur 2 années",
    tagText: "STANDARD",
    tagColor: "bg-green-100 text-green-700",
    durationText: "8 mois",
    features: [
      "Début : Janvier 2027",
      "Prononciation",
      "Base de la lecture",
      "Pratique"
    ],
    price: "649 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "tajwid_intensif",
    imageUrl: "/images/formations/tajwid-intensif-1.jpg",
    title: "Tajwid Intensif",
    subtitle: "Apprendre à lire le Coran avec les règles de Tajwid en 3 Mois",
    tagText: "INTENSIF",
    tagColor: "bg-orange-100 text-orange-700",
    durationText: "3 mois",
    features: [
      "Début : Janvier 2027",
      "Méthode intensive",
      "Coach en direct + audio 24/24h",
      "Diplôme final"
    ],
    price: "649 €",
    priceSub: "/ SESSION",
    isRecommended: true,
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "sciences_du_coran",
    imageUrl: "/images/formations/sc-du-coran-dsita-1.png",
    title: "Sciences du Coran",
    subtitle: "Découvrez l'histoire de la révélation et de la préservation du Livre Saint. Module passionnant.",
    tagText: "HISTOIRE",
    tagColor: "bg-amber-100 text-amber-700",
    durationText: "4 à 5 mois",
    features: [
      "Début : dimanche 10 janvier 2027",
      "1h direct + replay dispo",
      "Révélation du Coran",
      "Préservation du Coran",
      "Rôle des Compagnons",
      "Sagesse et Miracles liés au Coran"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "civilisation_arabo_musulmane",
    imageUrl: "/images/formations/civ-mus-dist-1.png",
    title: "Civilisation Arabo-Musulmane",
    subtitle: "Explorez l'âge d'or des sciences, des arts et de la philosophie arabo-musulmane.",
    tagText: "HISTOIRE",
    tagColor: "bg-amber-100 text-amber-700",
    durationText: "Mercredi 20h-21h",
    features: [
      "Module 4 mois",
      "Début : mercredi 6 janvier 2027",
      "Histoire & Sciences",
      "Arts & Philosophie",
    ],
    price: "349 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  /*
  {
    id: "sciences_hadith",
    title: "Sciences du Hadith",
    subtitle: "Comprendre la parole du Prophète (ﷺ) et les efforts des savants pour sa préservation.",
    tagText: "AUTHENTICITÉ",
    tagColor: "bg-teal-100 text-teal-700",
    durationText: "10 mois",
    features: [
      "Étude de la Sunnah",
      "Science des rapporteurs",
      "Authentification",
      "Cours interactifs"
    ],
    price: "349 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  */
  {
    id: "memoriser_coran",
    imageUrl: "/images/formations/memorisation-tilawa-1.jpg",
    title: "HIFZ (Mémorisation) ou TILAWA (lecture fluide) du Coran",
    subtitle: "Accompagnement personnalisé pour mémoriser le livre d'ALLAH ou perfectionner sa lecture",
    tagText: "HIFZ",
    tagColor: "bg-amber-100 text-amber-700",
    durationText: "4 mois",
    features: [
      "Correction lecture",
      "Révision suivie",
      "Progression par Hizb",
      "Soutien spirituel"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte",
    keywords: ["hifz", "hifdh", "mémorisation", "memorisation", "tilawa", "récitation", "recitation", "lecture fluide", "lecture", "coran"]
  },
  {
    id: "al_aqida",
    imageUrl: "/images/formations/ibn-ashir-cover.png",
    title: "Al-'Aqîda",
    subtitle: "Étude d'Al-Murshid al-Mu'în d'Ibn 'Âshir : les fondements de la foi musulmane sunnite.",
    tagText: "FOI",
    tagColor: "bg-green-100 text-green-700",
    durationText: "4 mois",
    features: [
      "Matn d'Ibn 'Âshir",
      "Fondements de la foi",
      "Monde invisible",
      "Cours hebdomadaire"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "as_sirah",
    imageUrl: "/images/formations/sirah-distance-1.png",
    title: "Sîrah An-Nabawiyya",
    subtitle: "Découvrez la vie du Prophète ﷺ, de sa naissance à Médine, un guide pour l'humanité.",
    tagText: "BIOGRAPHIE",
    tagColor: "bg-amber-100 text-amber-700",
    durationText: "8 mois",
    features: [
      "Période Mécquoise",
      "Période Médinoise",
      "Enseignements & Vertus",
      "Lien spirituel"
    ],
    price: "649 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "spiritualite_islam",
    imageUrl: "/images/formations/spiritualite-distance.png",
    title: "Spiritualité Musulmane",
    subtitle: "Initiez-vous à l'éducation de l'âme et aux préceptes profonds de l'Islam.",
    tagText: "ÉDUCATION",
    tagColor: "bg-purple-100 text-purple-700",
    durationText: "4 mois",
    features: [
      "Début : Janvier 2027",
      "Éducation de l'âme",
      "Purification du cœur",
      "Paiement en 4 fois"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "cours_particuliers",
    imageUrl: "/images/formations/cours-particulier-1.png",
    title: "Cours Particuliers",
    subtitle: "Apprentissage individuel du Coran et Tajwid pour adultes et enfants.",
    tagText: "SUR-MESURE",
    tagColor: "bg-purple-100 text-purple-700",
    durationText: "À la carte",
    features: [
      "Programme 100% solo",
      "Rythme personnalisé",
      "Tous niveaux",
      "Adultes & Enfants"
    ],
    price: "Sur Devis",
    priceSub: "/ PERSONNALISÉ",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "arabe_enfant_distance",
    imageUrl: "/images/formations/arabe-enfant-distance-1.jpg",
    title: "ARABE (Enfant)",
    subtitle: "Méthode d’apprentissage de la langue arabe avec interactivité et suivi progressif.",
    tagText: "ENFANT",
    tagColor: "bg-blue-100 text-blue-700",
    durationText: "1 an",
    features: [
      "1h en direct",
      "Max 10",
      "Manuel progressif",
      "Certifié"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "enfant"
  },


  {
    id: "tajwid_enfant_distance",
    imageUrl: "/images/formations/tajwid-enfant-distance-1.jpg",
    title: "Tajwid (Enfant)",
    subtitle: "Cours de Tajwid en ligne pour enfants. Apprendre et réciter le Coran correctement.",
    tagText: "ENFANT",
    tagColor: "bg-green-100 text-green-700",
    durationText: "8 mois",
    features: [
      "Cours en direct + replay dispo",
      "Apprentissage de la lecture",
      "Règles de Tajwid",
      "Correction Sourates"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "enfant"
  },
  {
    id: "formation_enseignante_tajwid",
    imageUrl: "/images/formations/enseignant-tajwid-1.jpg",
    title: "Formation Enseignant Tajwid",
    subtitle: "Apprendre à enseigner le Tajwid avec une méthode éprouvée et devenir un véritable pédagogue.",
    tagText: "PRO",
    tagColor: "bg-blue-100 text-blue-700",
    durationText: "",
    features: [
      "Méthode Les Clés du Coran",
      "Pédagogie & didactique",
      "Gestion de classe",
      "Certification ISHES"
    ],
    price: "Sur Devis",
    priceSub: "/ PERSONNALISÉ",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "formation_enseignante_tarbya",
    imageUrl: "/images/formations/enseignant-tarbya-islamya-1.jpg",
    title: "Formation Enseignant Tarbya",
    subtitle: "Transmettre les valeurs de l'Islam avec pédagogie et former la génération musulmane de demain.",
    tagText: "PRO",
    tagColor: "bg-ishes-blue/10 text-ishes-blue",
    durationText: "Sur demande",
    features: [
      "Pédagogie bienveillante",
      "Éducation de l'âme (Enfants)",
      "Gestion de classe",
      "Certification ISHES"
    ],
    price: "Sur Devis",
    priceSub: "/ PERSONNALISÉ",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "tarbiya_islamiya",
    imageUrl: "/images/formations/tarbya-islamya-distance-1.jpg",
    title: "Tarbiya Islamiya",
    subtitle: "Éveil du cœur et amour d'Allah. Un cours pour préserver la Fitra de vos enfants.",
    tagText: "SPIRITUALITÉ",
    tagColor: "bg-amber-100 text-amber-700",
    durationText: "8 mois",
    features: [
      "Professeure diplômée",
      "Pédagogie active",
      "Éveil spirituel",
      "À partir de 6 ans"
    ],
    price: "399 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "enfant"
  },

  {
    id: "arabe_adulte",
    imageUrl: "/images/formations/arabe-ditanvce-1.png",
    title: "Arabe Littéraire (Adulte)",
    subtitle: "Apprenez l'arabe de chez vous avec des professeurs natifs et une méthode interactive.",
    tagText: "LANGUE",
    tagColor: "bg-blue-100 text-blue-700",
    durationText: "8 mois",
    features: [
      "Début : Janvier 2027",
      "Cours en direct",
      "Accès aux replays",
      "Suivi personnalisé"
    ],
    price: "649 €",
    priceSub: "/ SESSION",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "pack_accompagnement",
    imageUrl: "/images/formations/pack-acc-1.png",
    title: "Pack Accompagnement",
    subtitle: "Groupe WhatsApp, lives mensuels et module spiritualité exclusif pour booster ton parcours.",
    tagText: "INCLUS",
    tagColor: "bg-ishes-gold/20 text-ishes-gold",
    durationText: "8 mois",
    features: [
      "Vivre au quotidien",
      "Groupe d'entraide",
      "Cours de spiritualité",
      "Accès Early Bird"
    ],
    price: "49 €",
    originalPrice: "399 €",
    priceSub: "/ AN",
    type: "distanciel",
    audience: "adulte"
  },
  {
    id: "correction_fatiha",
    imageUrl: "/images/ai_quran.png",
    title: "Cours de Fatiha gratuit",
    subtitle: "Cours de Fatiha avec professeur, groupe WhatsApp, 100 % gratuit. Al-Fatiha et 3 dernières sourates.",
    tagText: "OFFERT",
    tagColor: "bg-green-100 text-green-700",
    durationText: "Session",
    features: [
      "Professeur en direct",
      "Groupe WhatsApp",
      "Fatiha & 3 sourates",
      "100 % gratuit"
    ],
    price: "0 €",
    priceSub: "GRATUIT",
    type: "distanciel",
    audience: "adulte",
    keywords: [
      "cours de fatiha",
      "cours fatiha gratuit",
      "correction fatiha",
      "groupe whatsapp",
    ],
  },
];

export function ProgramContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [activeMode, setActiveMode] = useState<"presentiel" | "distanciel">("distanciel");
  const [activeAudience, setActiveAudience] = useState<"adulte" | "enfant">("adulte");
  const [slotsStatus, setSlotsStatus] = useState<any[]>([]);
  const [selectedDayFilter, setSelectedDayFilter] = useState<string>("tous");
  const [searchQuery, setSearchQuery] = useState<string>("");

  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch('/api/classes/status');
        const data = await res.json();
        if (!data.error) setSlotsStatus(data);
      } catch (err) {
        console.error("Failed to fetch slots status", err);
      }
    };
    fetchStatus();
  }, []);

  const getSlotStatus = (program: { id: string; day?: string }) => {
    const classId = FEMME_PRESENTIEL_CLASS_BY_PLAN[program.id];
    if (!program.day && classId == null) return null;
    return {
      est_plein: isPresentielCardFull(slotsStatus, { day: program.day, classId }),
    };
  };

  useEffect(() => {
    const mode = searchParams.get("mode");
    if (mode === "presentiel" || mode === "distanciel") {
      setActiveMode(mode);
    }
  }, [searchParams]);

  const filteredPrograms = PROGRAMS.filter((p) => {
    if (p.type !== activeMode || p.audience !== activeAudience) return false;

    if (searchQuery.trim() !== "") {
      const query = searchQuery.toLowerCase();
      const matchTitle = p.title.toLowerCase().includes(query);
      const matchSubtitle = p.subtitle.toLowerCase().includes(query);
      const matchFeatures = p.features.some(f => f.toLowerCase().includes(query));
      const matchKeywords = p.keywords?.some(k => k.toLowerCase().includes(query)) || false;
      return matchTitle || matchSubtitle || matchFeatures || matchKeywords;
    }

    return true;
  });
  useEffect(() => {
    setSelectedDayFilter("tous");
    setSearchQuery("");
  }, [activeAudience, activeMode]);

  const filteredPresentielClasses = PRESENTIEL_CLASSES.filter(c => {
    if (c.audience !== activeAudience) return false;

    if (selectedDayFilter !== "tous" && c.jour !== selectedDayFilter) return false;

    if (searchQuery.trim() !== "") {
      const query = searchQuery.toLowerCase();
      const matchNiveau = c.niveau.toLowerCase().includes(query);
      const matchHoraire = c.horaire.toLowerCase().includes(query);
      const matchAge = c.ageCondition.toLowerCase().includes(query);
      return matchNiveau || matchHoraire || matchAge;
    }

    return true;
  });

  return (
    <>
      {/* HERO SECTION */}
      <section className="relative w-full overflow-hidden bg-[#fafafa]">
        {/* Quran Background Image - Right Side */}
        <div className="absolute top-0 right-0 w-full lg:w-[55%] h-full z-0">
          <div className="absolute inset-y-0 left-0 w-full sm:w-1/2 bg-gradient-to-r from-[#fafafa] to-transparent z-10" />
          <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-[#fafafa] to-transparent z-10 lg:hidden" />
          <Image
            src="/images/quran-coffee.png"
            alt="Apprentissage du Coran et de l'arabe à l'Institut ISHES"
            fill
            sizes="(max-width: 1024px) 100vw, 55vw"
            className="object-cover object-center lg:object-left opacity-20 lg:opacity-100"
            priority
          />
        </div>

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 pt-32 pb-16 z-10">
          <ArabicBackground />
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-16 relative z-20">
            <div className="max-w-2xl relative">
              <div className="font-black tracking-widest text-xs uppercase mb-6 text-ishes-gold">
                Catalogue des formations ISHES
              </div>
              <h1 className="ishes-heading text-[40px] sm:text-5xl md:text-6xl font-black text-ishes-blue leading-[1.1] tracking-tight mb-6">
                Cours d&apos;arabe, Tajwid &amp; sciences islamiques
                <br />
                <span className="text-ishes-gold">Toulouse &amp; en ligne.</span>
              </h1>
              <p className="text-lg sm:text-xl text-gray-500 font-medium max-w-lg leading-relaxed">
                Présentiel ou distanciel, adulte ou enfant : choisis le parcours adapté pour apprendre la langue arabe, lire le Coran et comprendre ta religion.
              </p>
            </div>

          <div className="flex flex-col gap-6 w-full lg:w-auto relative bg-white/90 backdrop-blur-md p-8 sm:p-10 rounded-[2.5rem] shadow-2xl shadow-black/5 border border-white/50">
            <div className="text-center mb-2 hidden lg:block">
              <span className="text-ishes-dark font-black text-[11px] uppercase tracking-widest">
                Sélectionnez ici<br/>pour choisir<br/>la formation !
              </span>
            </div>

            <div className="flex flex-col gap-5">
              {/* Mode Toggle Switch (Présentiel / Distanciel) */}
              <div className="bg-gray-50 p-1.5 rounded-2xl flex items-center shadow-inner shrink-0 w-full sm:min-w-[340px]">
                <button
                  onClick={() => setActiveMode("presentiel")}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl font-bold text-sm transition-all ${activeMode === "presentiel"
                    ? "bg-white text-ishes-gold shadow-md transform scale-100 border border-gray-100"
                    : "text-gray-500 hover:text-gray-700"
                    }`}
                >
                  <MapPin className="w-4 h-4" /> Présentiel
                </button>
                <button
                  onClick={() => setActiveMode("distanciel")}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl font-bold text-sm transition-all ${activeMode === "distanciel"
                    ? "bg-ishes-dark text-white shadow-md transform scale-100"
                    : "text-gray-500 hover:text-gray-700"
                    }`}
                >
                  <Monitor className="w-4 h-4" /> Distanciel
                </button>
              </div>

              {/* Audience Toggle Switch (Adulte / Enfant) */}
              <div className="bg-gray-50 p-1.5 rounded-2xl flex items-center shadow-inner shrink-0 w-full sm:min-w-[340px]">
                <button
                  onClick={() => setActiveAudience("adulte")}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl font-bold text-sm transition-all ${activeAudience === "adulte"
                    ? "bg-ishes-dark text-white shadow-md transform scale-100"
                    : "text-gray-500 hover:text-gray-700"
                    }`}
                >
                  <User className="w-4 h-4" /> Adulte
                </button>
                <button
                  onClick={() => setActiveAudience("enfant")}
                  className={`flex-1 flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl font-bold text-sm transition-all ${activeAudience === "enfant"
                    ? "bg-white text-gray-700 shadow-md transform scale-100 border border-gray-100"
                    : "text-gray-500 hover:text-gray-700"
                    }`}
                >
                  <Baby className="w-4 h-4" /> Enfant
                </button>
              </div>
            </div>
          </div>
        </div>
        </div>
      </section>

      {/* DIVIDER */}
      <div className="w-full h-px bg-gray-100 max-w-7xl mx-auto mb-10 px-6"></div>

      {/* SEARCH BAR */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 mb-10">
        <div className="relative max-w-md">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Search className="h-5 w-5 text-gray-400" />
          </div>
          <input
            type="text"
            placeholder="Rechercher une formation..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="block w-full pl-11 pr-4 py-3.5 bg-white border border-gray-200 rounded-2xl text-sm font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#008953]/20 focus:border-ishes-blue transition-all shadow-sm"
          />
        </div>
      </div>

      {/* PROGRAMS GRID */}
      <section className="max-w-7xl mx-auto px-3 sm:px-6">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 lg:gap-8">
          {filteredPrograms.map((program, index) => {
            const isPresentiel = program.type === "presentiel";
            const isFull = isPresentiel && Boolean(getSlotStatus(program)?.est_plein);
            const accentColor = isPresentiel ? "text-ishes-gold" : "text-ishes-blue";
            const btnColor = isPresentiel ? "bg-ishes-gold hover:bg-[#b0935b]" : "bg-ishes-blue hover:bg-[#007044]";

            const infoUrl =
              (program.id === 'tajwid_standard' || program.id === 'tajwid-standard-presentiel') ? '/fr/cours-lecture-tajwid' :
                program.id === 'tajwid_intensif' ? '/fr/cours-tajwid-intensif' :
                  (program.id === 'arabe_adulte' || program.id === 'arabe-adulte-presentiel') ? '/fr/cours-arabe-adulte' :
                    program.id === 'femme-debutante-presentiel' ? '/fr/cours-presentiel-femme-debutante' :
                      program.id === 'femme-intermediaire-presentiel' ? '/fr/cours-presentiel-femme-intermediaire' :
                        program.id === 'tajwid_enfant_distance' ? '/fr/cours-tajwid-enfant' :
                          (program.id.includes('enfant-') && program.id.includes('-presentiel')) ? '/fr/cours-presentiel-enfant' :
                            (program.id === 'arabe_coran_junior' || program.id.includes('enfant')) ? '/fr/cours-arabe-enfant' :
                            program.id === 'tarbiya_islamiya' ? '/fr/formation-tarbya-islamya' :
                              program.id === 'sciences_du_coran' ? '/fr/cours-sciences-coran' :
                                program.id === 'sciences_hadith' ? '/fr/cours-sciences-hadith' :
                                  program.id === 'memoriser_coran' ? '/fr/cours-memoriser-coran' :
                                    program.id === 'al_aqida' ? '/fr/cours-al-aqida' :
                                      program.id === 'as_sirah' ? '/fr/cours-as-sirah' :
                                        program.id === 'spiritualite_islam' ? '/fr/spiritualite-islam' :
                                          program.id === 'correction_fatiha' ? '/fr/correction-fatiha' :
                                            program.id === 'cours_particuliers' ? '/fr/cours-particuliers' :
                                              program.id === 'fiqh_malikite' ? '/fr/cours-fiqh-malikite' :
                                                program.id === 'sciences_islamiques' ? '/fr/sciences-islamiques' :
                                                  program.id === 'pack_accompagnement' ? '/fr/pack-accompagnement' :
                                                    program.id === 'civilisation_arabo_musulmane' ? '/fr/civilisation-arabo-musulmane' :
                                                      program.id === 'formation_enseignante_tarbya' ? '/fr/formation-enseignant-tarbya' :
                                                        program.id === 'formation_enseignante_tajwid' ? '/fr/formation-enseignant-tajwid' :
                                                          `/program/${program.id}`;

            if (ENFANT_DISTANCE_CARD_IDS.has(program.id)) {
              return (
                <EnfantDistanceCard
                  key={program.id}
                  id={program.id}
                  imageUrl={program.imageUrl}
                  price={program.price}
                  infoUrl={infoUrl}
                  inscriptionUrl={`/inscription?plan=${program.id}&audience=${program.audience}`}
                  index={index}
                  onOpen={() => router.push(infoUrl)}
                />
              );
            }

            return (
              <div key={program.id} onClick={() => router.push(infoUrl)} className="block w-full cursor-pointer">
                <motion.div
                  initial={{ scale: 1 }}
                  whileInView={{ scale: [1, 1.08, 1] }}
                  viewport={{ once: false, amount: 0.3 }}
                  transition={{ duration: 1.2, repeat: Infinity, ease: "easeInOut", repeatDelay: 2.5, delay: (index % 3) * 0.3 }}
                className={`cursor-pointer flex flex-col relative rounded-[2rem] bg-white transition-all hover:shadow-2xl hover:-translate-y-1.5 duration-300 overflow-hidden ${isFull
                  ? "border-2 border-red-200 shadow-sm"
                  : program.isRecommended
                  ? "border-[3px] border-ishes-blue shadow-md"
                  : "border border-gray-100 shadow-sm"
                  }`}
              >
                {/* IMAGE COVER */}
                <div className={`w-full h-32 sm:h-48 relative shrink-0 overflow-hidden ${program.id === 'al_aqida' ? 'bg-[#140e08]' : 'bg-gray-100'}`}>
                  <Image 
                    src={program.imageUrl || "https://images.unsplash.com/photo-1584286595398-a59f21d313f5?auto=format&fit=crop&w=600&q=80"} 
                    alt={program.id === 'al_aqida'
                      ? "Couverture d'Al-Murshid al-Mu'în d'Ibn 'Âshir — cours d'Al-'Aqîda, Institut ISHES"
                      : `${program.title} — formation Institut ISHES`} 
                    fill 
                    sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                    className={program.id === 'al_aqida' ? 'object-cover object-[center_38%]' : 'object-cover'}
                  />
                  {/* Gradient Overlay for tags */}
                  <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/60 to-transparent z-0" />
                  
                  {/* RECOMMENDED BADGE - MOVED OVER THE IMAGE */}
                  {isFull ? (
                    <div className="absolute top-0 inset-x-0 bg-red-600 text-white text-[10px] sm:text-xs font-black uppercase tracking-widest text-center py-2 flex items-center justify-center gap-2 shadow-sm z-20">
                      Formation complète — plus de places
                    </div>
                  ) : program.isRecommended ? (
                    <div className="absolute top-0 inset-x-0 bg-ishes-blue text-white text-xs font-bold uppercase tracking-widest text-center py-2 flex items-center justify-center gap-2 shadow-sm z-10">
                      <Star className="w-3.5 h-3.5 fill-white" /> Recommandé
                    </div>
                  ) : null}

                  {/* TAGS ROW - MOVED OVER THE IMAGE */}
                  <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between z-10">
                    <span className={`px-2.5 py-1 rounded-full text-[9px] font-extrabold tracking-widest uppercase shadow-sm ${program.tagColor ? program.tagColor.replace('bg-', 'bg-white/90 text-') : 'bg-white/90 text-ishes-blue'}`}>
                      {program.tagText || (isPresentiel ? "Présentiel" : "A distance")}
                    </span>
                    {program.durationText && (
                      <span className={`px-3 py-1 rounded-full text-[10px] font-black tracking-wider uppercase flex items-center gap-1 border shadow-sm ${isPresentiel
                        ? "bg-white/90 text-ishes-blue border-white"
                        : "bg-white/90 text-blue-700 border-white"
                        }`}>
                        <span>📅</span> {program.durationText}
                      </span>
                    )}
                  </div>
                </div>

                <div className="p-3 sm:p-6 flex-1 flex flex-col pt-3 sm:pt-4">
                  {/* TITLE & DESC */}
                  <h2 className="text-sm sm:text-xl font-black text-[#101828] mb-1 sm:mb-2 tracking-tight line-clamp-2">{program.title}</h2>
                  <p className="text-[10px] sm:text-sm text-gray-500 leading-snug sm:leading-relaxed min-h-auto mb-2 sm:mb-4 font-medium line-clamp-2 sm:line-clamp-3">
                    {program.subtitle}
                  </p>

                  {/* INFORMATIONS CLÉS */}
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 sm:gap-x-4 sm:gap-y-2.5 mb-3 sm:mb-5 mt-1 sm:mt-2">
                    {program.id === "formation_enseignante_tajwid" ? (
                      <>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <CalendarDays className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Octobre 2026</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Clock className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">2 cours / semaine</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Lundi & Jeudi - 19h30</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Monitor className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">En direct</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Zoom + Replays</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Award className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Certification</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Enseignant ISHES</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2 col-span-2">
                          <Hourglass className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Durée</span><br/><span className="font-medium text-[8px] sm:text-[10px]">4 à 5 mois</span>
                          </span>
                        </div>
                      </>
                    ) : program.id === "formation_enseignante_tarbya" ? (
                      <>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <CalendarDays className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Octobre 2026</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Clock className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">2 cours / semaine</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Mardi et vendredi 19H30</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Monitor className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">En direct</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Zoom + Replays</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Award className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Certification</span><br/><span className="font-medium text-[8px] sm:text-[10px]">Enseignant ISHES</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Hourglass className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Durée</span><br/><span className="font-medium text-[8px] sm:text-[10px]">4 à 5 mois</span>
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Gift className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 leading-tight">
                            <span className="font-bold">Tous les supports</span><br/><span className="font-medium text-[8px] sm:text-[10px]">inclus</span>
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        {!program.id.includes("enseignant") && (
                          <div className="flex items-start gap-1.5 sm:gap-2">
                            <Clock className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                            <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                              Durée : {isPresentiel ? (program.audience === 'enfant' ? "1 année scolaire" : "1 an") : program.durationText}
                            </span>
                          </div>
                        )}
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Users className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                            Public : {program.audience === 'enfant' ? "Enfants" : (program.id.includes("femme") ? "Femmes" : "Adultes")}
                          </span>
                        </div>
                        <div className="flex items-start gap-1.5 sm:gap-2">
                          <Monitor className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                          <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                            Format : {isPresentiel ? "Présentiel" : "À dist."}
                          </span>
                        </div>
                        {!program.id.includes("enseignant") && program.id !== "pack_accompagnement" && (
                          <div className="flex items-start gap-1.5 sm:gap-2">
                            <CalendarDays className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                            <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                              {isPresentiel ? `Horaires : ${program.durationText}` : (program.id === 'tajwid_standard' ? "Rythme : 1h/sem." : (program.id === 'tajwid_intensif' ? "Rythme : 2h/sem." : (program.id === 'memoriser_coran' ? "Rythme : 2x par semaine" : "Rythme : 1h/sem.")))}
                            </span>
                          </div>
                        )}
                        {!isPresentiel && program.id !== "cours_particuliers" && program.id !== "pack_accompagnement" && (
                          <div className="flex items-start gap-1.5 sm:gap-2">
                            <Play className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                            <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                              {program.id.includes("enseignant") ? "Replays" : "Replays inclus"}
                            </span>
                          </div>
                        )}
                        {program.id !== "cours_particuliers" && program.id !== "correction_fatiha" && program.id !== "pack_accompagnement" && !(isPresentiel && program.audience === 'enfant') && (
                          <div className="flex items-start gap-1.5 sm:gap-2">
                            <Award className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                            <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                              {program.id === 'tajwid_standard' || isPresentiel ? "Diplôme de fin" : "Diplôme ISHES"}
                            </span>
                          </div>
                        )}
                        {program.id === "memoriser_coran" && (
                          <div className="flex items-start gap-1.5 sm:gap-2">
                            <BookOpen className={`w-3 h-3 sm:w-3.5 sm:h-3.5 ${accentColor} shrink-0 mt-0.5`} />
                            <span className="text-[9px] sm:text-xs text-gray-700 font-bold leading-tight">
                              Pré requis : connaissances du Tajwid
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* PRICE & CTA */}
                  <div className="flex flex-col gap-2 sm:gap-3 mt-auto pt-2 sm:pt-3 border-t border-gray-50">
                    <div className="flex items-end justify-between mb-1">
                      <div>
                        {program.originalPrice && !(program.id === "pack_accompagnement" && isPackOfferActive()) && (
                          <div className="text-[10px] sm:text-sm font-bold text-gray-400 line-through mb-0.5 sm:mb-1">
                            Valeur : {program.originalPrice}
                          </div>
                        )}
                        {(() => {
                          // Pack Accompagnement offert à tous pendant l'offre (inscription gratuite).
                          if (program.id === "pack_accompagnement" && isPackOfferActive()) {
                            return (
                              <>
                                <div className="flex items-center gap-1.5 sm:gap-2 mb-0.5 sm:mb-1">
                                  <s className="text-xs sm:text-base font-bold text-red-500 decoration-red-500 decoration-2">{program.originalPrice || program.price}</s>
                                </div>
                                <div className="text-lg sm:text-3xl font-black text-emerald-600 tracking-tight leading-none">OFFERT</div>
                                <div className="text-[9px] sm:text-[11px] font-bold text-gray-500 mt-1">Jusqu’au 31 décembre 2026</div>
                              </>
                            );
                          }
                          // Offre distanciel (−50 €) : tarif habituel barré en rouge, tarif remisé affiché.
                          const offer = program.type === "distanciel" && !program.originalPrice
                            ? applyDistancielOffer(parsePriceEuros(program.price), { slug: program.id, type: program.type })
                            : null;
                          if (!offer || offer.discount <= 0) {
                            return <div className="text-lg sm:text-3xl font-black text-[#101828] tracking-tight leading-none">{program.price}</div>;
                          }
                          return (
                            <>
                              <div className="flex items-center gap-1.5 sm:gap-2 mb-0.5 sm:mb-1">
                                <s className="text-xs sm:text-base font-bold text-red-500 decoration-red-500 decoration-2">{formatEuros(offer.original)}</s>
                                <span className="rounded-full bg-red-500 px-1.5 py-0.5 text-[8px] sm:text-[10px] font-black uppercase tracking-wider text-white">−{offer.discount} €</span>
                              </div>
                              <div className="text-lg sm:text-3xl font-black text-[#101828] tracking-tight leading-none">{formatEuros(offer.current)}</div>
                            </>
                          );
                        })()}
                        {!(program.id === "pack_accompagnement" && isPackOfferActive()) && (
                          <div className="text-[8px] sm:text-[10px] font-black text-gray-400 uppercase tracking-widest mt-0.5 sm:mt-1">
                            {program.priceSub}
                          </div>
                        )}
                        {program.price !== "0 €" && program.price !== "Sur Devis" && program.price !== "Devis" && program.price !== "GRATUIT" && !(program.id === "pack_accompagnement" && isPackOfferActive()) && (
                          <div className="text-[10px] font-bold text-ishes-blue uppercase tracking-wide mt-1.5 flex items-center gap-1">
                            <span>💳</span> {isPresentiel ? "Paiement en 1x, 3x, 5x ou 10x" : "Paiement en 1x, 3x ou 5x"}
                          </div>
                        )}
                        {isPresentiel && (
                          <div className="mb-2 mt-2">
                            {isFull ? (
                              <div className="flex items-center gap-2 text-red-600 font-black uppercase text-[10px] bg-red-50 px-3 py-2 rounded-xl border border-red-100">
                                <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                                Formation complète
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 text-green-600 font-black uppercase text-[10px] bg-green-50 px-3 py-2 rounded-xl border border-green-100">
                                <div className="w-2 h-2 rounded-full bg-green-500" />
                                Places disponibles
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3 font-black text-[9px] sm:text-[10px] tracking-widest uppercase">
                      <Link
                        href={infoUrl}
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center justify-center bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 py-2.5 sm:py-3.5 rounded-xl transition-all shadow-sm"
                      >
                        Info
                      </Link>
                      <motion.div
                        animate={{ scale: [1, 1.05, 1] }}
                        transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut", repeatDelay: 2.5, delay: index * 0.5 }}
                        className="flex"
                      >
                        {program.id.startsWith('formation_enseignante_') ? (
                          <Link
                            href="/fr/rendez-vous"
                            onClick={(e) => e.stopPropagation()}
                            className={`w-full flex items-center justify-center ${btnColor} text-white py-2.5 sm:py-3.5 rounded-xl shadow-md transition-all`}
                          >
                            Demander un devis
                          </Link>
                        ) : isPresentiel ? (
                          <Link
                            href={`/inscription?plan=${program.id}&slot=${program.day?.toLowerCase()}&audience=${program.audience}`}
                            onClick={(e) => e.stopPropagation()}
                            className={`w-full flex items-center justify-center ${btnColor} text-white py-2.5 sm:py-3.5 rounded-xl shadow-md transition-all ${isFull ? "opacity-50 pointer-events-none grayscale" : ""
                              }`}
                          >
                            {isFull
                              ? "Formation complète"
                              : (program.audience === 'enfant' ? "Inscrire" : "S'inscrire")
                            }
                          </Link>
                        ) : program.id === 'cours_particuliers' ? (
                          <Link
                            href="/fr/contact"
                            onClick={(e) => e.stopPropagation()}
                            className={`w-full flex items-center justify-center ${btnColor} text-white py-2.5 sm:py-3.5 rounded-xl shadow-md transition-all`}
                          >
                            Nous Contacter
                          </Link>
                        ) : (
                          <Link
                            href={`/inscription?plan=${program.id}&audience=${program.audience}`}
                            onClick={(e) => e.stopPropagation()}
                            className={`w-full flex items-center justify-center ${btnColor} text-white py-2.5 sm:py-3.5 rounded-xl shadow-md transition-all`}
                          >
                            S'inscrire
                          </Link>
                        )}
                      </motion.div>
                    </div>
                  </div>
                </div>
              </motion.div>
              </div>
            );
          })}
        </div>
        {filteredPrograms.length === 0 && (
          <div className="text-center py-20 bg-gray-50 rounded-[2rem] border border-gray-100">
            <h3 className="text-xl font-bold text-gray-800 mb-2">Aucune formation disponible</h3>
            <p className="text-gray-500">
              Il n'y a pas encore de formation pour le mode {activeMode === "presentiel" ? "Présentiel" : "Distanciel"}
              et le public {activeAudience === "adulte" ? "Adulte" : "Enfant"}.
            </p>
          </div>
        )}
      </section>


    </>
  );
}
