"use client";

import { useEffect } from "react";
import { sendAdsConversion, sendAnalyticsEvent } from "@/lib/google-tag";

const SENT_KEY_PREFIX = "ishes_purchase_tracked_";

/**
 * Page d'arrivée après un paiement Stripe réussi (/sign-up?…&session_id=cs_…).
 * Le montant est relu côté serveur auprès de Stripe : la conversion ne part que
 * pour une session réellement payée, une seule fois par commande.
 */
export function PurchaseConversion({ sessionId, account }: { sessionId?: string; account?: string }) {
  useEffect(() => {
    if (!sessionId || !/^cs_(live|test)_[A-Za-z0-9]+$/.test(sessionId)) return;
    const sentKey = `${SENT_KEY_PREFIX}${sessionId}`;
    try {
      if (window.localStorage.getItem(sentKey)) return;
    } catch {
      /* stockage indisponible : Google dédoublonne via transaction_id */
    }

    let cancelled = false;
    const qs = new URLSearchParams({ session_id: sessionId, ...(account ? { acct: account } : {}) });
    fetch(`/api/checkout/conversion?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { paid?: boolean; value?: number } | null) => {
        if (cancelled || !data?.paid || typeof data.value !== "number" || data.value <= 0) return;
        sendAnalyticsEvent("purchase", { transaction_id: sessionId, value: data.value, currency: "EUR" });
        const sent = sendAdsConversion("purchase", { value: data.value, transactionId: sessionId });
        if (sent) {
          try {
            window.localStorage.setItem(sentKey, "1");
          } catch {
            /* ignoré */
          }
        }
      })
      .catch(() => {
        /* le suivi ne doit jamais gêner la création de compte */
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, account]);

  return null;
}
