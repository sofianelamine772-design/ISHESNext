import { readConsent } from "@/lib/cookie-consent";
import { GOOGLE_ADS_CONVERSION_LABELS, GOOGLE_ADS_ID, gtag, sendAdsConversion } from "@/lib/google-tag";

export { GOOGLE_ADS_ID };
/** Libellé de la conversion « Envoi de formulaire de lead », compte 965-481-0994. */
export const GOOGLE_ADS_LEAD_LABEL = GOOGLE_ADS_CONVERSION_LABELS.lead;
export const GOOGLE_ADS_LEAD_SEND_TO = `${GOOGLE_ADS_ID}/${GOOGLE_ADS_LEAD_LABEL}`;

/**
 * Une seule conversion, après confirmation serveur.
 * Valeur 0 : une demande n'a pas le prix d'une formation.
 * Un clic WhatsApp, un formulaire invalide ou un rechargement ne passent pas ici.
 * Sans consentement « Publicité » : signal anonyme seulement, sans e-mail ni téléphone.
 */
export function trackLeadFormSent(
  transactionId: string,
  user?: { email?: string; phone?: string },
) {
  if (typeof window === "undefined" || !transactionId) return;
  const email = user?.email?.trim();
  const phone = user?.phone?.trim();
  // Données utilisateur avant la conversion (conversions améliorées), sous consentement.
  if (readConsent()?.ads && (email || phone)) {
    gtag("set", "user_data", {
      ...(email ? { email } : {}),
      ...(phone ? { phone_number: phone } : {}),
    });
  }
  sendAdsConversion("lead", { transactionId, value: 0 });
}

/** 06… → +33… pour le format attendu par Google (E.164). */
export function toE164Phone(raw: string): string | undefined {
  const compact = raw.replace(/[^\d+]/g, "");
  if (compact.length < 8) return undefined;
  if (compact.startsWith("+")) return compact;
  if (compact.startsWith("00")) return `+${compact.slice(2)}`;
  if (compact.startsWith("0")) return `+33${compact.slice(1)}`;
  return `+${compact}`;
}
