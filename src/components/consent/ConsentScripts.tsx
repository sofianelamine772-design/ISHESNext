"use client";

import { useEffect } from "react";
import { CONSENT_CHANGED_EVENT, readConsent, type CookieConsent } from "@/lib/cookie-consent";
import { applyGoogleConsent } from "@/lib/google-tag";

export { GA_MEASUREMENT_ID, GOOGLE_ADS_ID } from "@/lib/google-tag";

/**
 * Balise Google (Analytics + Ads) avec le mode de consentement v2.
 * Sans consentement, aucun script Google n'est injecté et aucun cookie
 * _ga / _gcl n'est déposé. Après un choix, les signaux ad_storage, ad_user_data,
 * ad_personalization et analytics_storage sont transmis à Google.
 */
export function ConsentScripts() {
  useEffect(() => {
    applyGoogleConsent(readConsent());
    const onChange = (e: Event) =>
      applyGoogleConsent((e as CustomEvent<CookieConsent>).detail ?? readConsent());
    window.addEventListener(CONSENT_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGED_EVENT, onChange);
  }, []);

  return null;
}
