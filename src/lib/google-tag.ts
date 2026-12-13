/**
 * Balise Google (gtag.js) : Google Analytics + Google Ads, mode de consentement v2.
 *
 * Mode « avancé » (demandé par le gestionnaire des campagnes) :
 * - La balise est chargée sur toutes les pages, avec les quatre signaux (ad_storage,
 *   ad_user_data, ad_personalization, analytics_storage) à « denied » par défaut.
 *   Tant qu'ils sont refusés, Google ne dépose ni ne lit aucun cookie : il reçoit des
 *   signaux sans identifiant, qui lui servent à estimer les conversions.
 * - Quand le visiteur accepte (ou change d'avis), on envoie « consent update ».
 * - Les conversions sont toujours transmises à la balise ; c'est elle qui applique le
 *   consentement (mesure complète si accepté, signal anonyme sinon).
 */
import { readConsent, type CookieConsent } from '@/lib/cookie-consent';

export const GA_MEASUREMENT_ID = 'G-WS8XG0WKXZ';
/** Compte Google Ads. Remplaçable sans toucher au code via NEXT_PUBLIC_GOOGLE_ADS_ID. */
export const GOOGLE_ADS_ID = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID?.trim() || 'AW-18510499480';

export type AdsConversionKind = 'purchase' | 'booking' | 'whatsapp' | 'signup' | 'lead';

/**
 * Libellés de conversion (la partie après « AW-…/ »), fournis par le compte Google Ads.
 * Tant qu'un libellé est vide, la conversion correspondante n'est simplement pas envoyée.
 * NB : les variables NEXT_PUBLIC_* doivent être écrites en toutes lettres pour être
 * incluses dans le code envoyé au navigateur.
 */
export const GOOGLE_ADS_CONVERSION_LABELS: Record<AdsConversionKind, string> = {
  purchase: process.env.NEXT_PUBLIC_GADS_LABEL_PURCHASE?.trim() || '',
  booking: process.env.NEXT_PUBLIC_GADS_LABEL_BOOKING?.trim() || '',
  whatsapp: process.env.NEXT_PUBLIC_GADS_LABEL_WHATSAPP?.trim() || '',
  signup: process.env.NEXT_PUBLIC_GADS_LABEL_SIGNUP?.trim() || '',
  lead: process.env.NEXT_PUBLIC_GADS_LABEL_LEAD?.trim() || '4wI2CKaE_50dEJidv_pE',
};

type GtagWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
};

const GTAG_SCRIPT_ID = 'ishes-gtag-js';
let defaultConsentSent = false;
let lastUpdate = '';
const configuredIds = new Set<string>();
const sentConversions = new Set<string>();

/** Signaux du mode de consentement v2 correspondant au choix du visiteur. */
export function consentSignals(consent: Pick<CookieConsent, 'analytics' | 'ads'> | null) {
  const ads = consent?.ads ? 'granted' : 'denied';
  return {
    ad_storage: ads,
    ad_user_data: ads,
    ad_personalization: ads,
    analytics_storage: consent?.analytics ? 'granted' : 'denied',
  } as const;
}

/** `gtag()` officiel : gtag.js attend l'objet `arguments`, pas un tableau. */
export function gtag(...args: unknown[]): void {
  if (typeof window === 'undefined') return;
  const w = window as GtagWindow;
  w.dataLayer = w.dataLayer || [];
  if (typeof w.gtag !== 'function') {
    w.gtag = function gtagShim() {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer!.push(arguments);
    };
  }
  w.gtag(...args);
}

/**
 * Met la balise Google en place et lui transmet le choix de cookies.
 * Appelée au chargement de chaque page et à chaque changement de choix.
 * Ordre imposé par Google : consent default → consent update → js → config.
 */
export function applyGoogleConsent(consent: Pick<CookieConsent, 'analytics' | 'ads'> | null) {
  if (typeof window === 'undefined') return;

  if (!defaultConsentSent) {
    defaultConsentSent = true;
    gtag('consent', 'default', consentSignals(null));
  }
  // Un choix a été fait (ou retiré après avoir été donné) : on le transmet, sans doublon.
  if (consent || lastUpdate) {
    const signals = consentSignals(consent);
    const key = JSON.stringify(signals);
    if (key !== lastUpdate) {
      lastUpdate = key;
      gtag('consent', 'update', signals);
    }
  }

  if (!document.getElementById(GTAG_SCRIPT_ID)) {
    gtag('js', new Date());
    const script = document.createElement('script');
    script.id = GTAG_SCRIPT_ID;
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GOOGLE_ADS_ID)}`;
    document.head.appendChild(script);
  }
  for (const id of [GOOGLE_ADS_ID, GA_MEASUREMENT_ID]) {
    if (!configuredIds.has(id)) {
      configuredIds.add(id);
      gtag('config', id);
    }
  }
}

/** Événement Google Analytics (la balise applique elle-même le consentement). */
export function sendAnalyticsEvent(name: string, params: Record<string, unknown> = {}) {
  if (typeof window === 'undefined') return;
  applyGoogleConsent(readConsent());
  gtag('event', name, { ...params, send_to: GA_MEASUREMENT_ID });
}

export type AdsConversionParams = {
  /** Montant en euros (achat). */
  value?: number;
  /** Identifiant unique : Google ignore les doublons portant le même identifiant. */
  transactionId?: string;
  /** Clé locale anti-doublon quand il n'y a pas d'identifiant de commande. */
  dedupeKey?: string;
};

/**
 * Envoie une conversion Google Ads. Renvoie `true` si elle est partie.
 * Ne fait rien si le libellé n'est pas configuré ou si c'est un doublon.
 * Sans consentement « Publicité », Google reçoit un signal sans cookie ni identifiant.
 */
export function sendAdsConversion(kind: AdsConversionKind, params: AdsConversionParams = {}): boolean {
  if (typeof window === 'undefined') return false;
  const label = GOOGLE_ADS_CONVERSION_LABELS[kind];
  if (!label) return false;

  const key = params.transactionId || params.dedupeKey;
  if (key) {
    const full = `${kind}:${key}`;
    if (sentConversions.has(full)) return false;
    sentConversions.add(full);
  }

  // Garantit que la balise est en place même si l'appel précède ConsentScripts.
  applyGoogleConsent(readConsent());
  gtag('event', 'conversion', {
    send_to: `${GOOGLE_ADS_ID}/${label}`,
    ...(typeof params.value === 'number' && Number.isFinite(params.value)
      ? { value: params.value, currency: 'EUR' }
      : {}),
    ...(params.transactionId ? { transaction_id: params.transactionId } : {}),
  });
  return true;
}

/** Réservé aux tests. */
export function __resetGoogleTagForTests() {
  defaultConsentSent = false;
  lastUpdate = '';
  configuredIds.clear();
  sentConversions.clear();
}
