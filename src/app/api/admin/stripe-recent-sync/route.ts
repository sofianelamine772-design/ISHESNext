import { NextResponse } from 'next/server';
import { syncRecentStripePaymentsAction } from '@/app/actions/students';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * POST /api/admin/stripe-recent-sync
 *
 * Synchronisation légère lancée à l'ouverture des écrans admin (liste des élèves,
 * facturation). Appelée par `fetch` et non comme Server Action : les Server
 * Actions d'un onglet passent une par une, cette vérification (plusieurs appels
 * Stripe) aurait retardé l'ouverture des dossiers et les clics de l'admin.
 * Contrôle administrateur et anti-rafale : dans syncRecentStripePaymentsAction.
 */
export async function POST() {
  const res = await syncRecentStripePaymentsAction();
  if (!res.success && res.error === 'Accès réservé aux administrateurs.') {
    return NextResponse.json(res, { status: 403 });
  }
  return NextResponse.json(res);
}
