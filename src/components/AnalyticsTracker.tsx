'use client';
import { useEffect } from 'react';
import { useUser } from '@clerk/nextjs';
import { sendAdsConversion, sendAnalyticsEvent } from '@/lib/google-tag';

/** Posé par la page /sign-up quand le formulaire de création de compte est affiché. */
export const SIGNUP_PENDING_KEY = 'ishes_signup_pending';
/** Un compte créé il y a plus longtemps n'est pas une « création de compte ». */
const SIGNUP_MAX_AGE_MS = 30 * 60 * 1000;

export function AnalyticsTracker() {
  const { isLoaded, isSignedIn, user } = useUser();

  // Clics WhatsApp / mail / téléphone, sur tout le site.
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('a');
      if (!target || !target.href) return;
      if (/(^|\/\/)(wa\.me|api\.whatsapp\.com)\//.test(target.href)) {
        sendAnalyticsEvent('whatsapp_click', { link_url: target.href });
        sendAdsConversion('whatsapp');
      }
      if (target.href.startsWith('mailto:') || target.href.startsWith('tel:')) {
        sendAnalyticsEvent('contact_request', { link_url: target.href });
      }
    };
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, []);

  // Réservation Calendly validée (le widget prévient la page par postMessage).
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)?calendly\.com$/.test(e.origin)) return;
      const data = e.data as { event?: unknown } | null;
      if (data && data.event === 'calendly.event_scheduled') {
        sendAnalyticsEvent('booking_scheduled');
        sendAdsConversion('booking', { dedupeKey: 'calendly' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Création de compte : le visiteur vient de /sign-up et son compte vient d'être créé.
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !user) return;
    let pending = false;
    try {
      pending = window.sessionStorage.getItem(SIGNUP_PENDING_KEY) === '1';
    } catch {
      return;
    }
    if (!pending) return;
    const createdAt = user.createdAt ? new Date(user.createdAt).getTime() : 0;
    const isNew = createdAt > 0 && Date.now() - createdAt < SIGNUP_MAX_AGE_MS;
    try {
      window.sessionStorage.removeItem(SIGNUP_PENDING_KEY);
    } catch {
      /* ignoré */
    }
    if (!isNew) return;
    sendAnalyticsEvent('sign_up');
    sendAdsConversion('signup', { transactionId: user.id });
  }, [isLoaded, isSignedIn, user]);

  return null;
}
