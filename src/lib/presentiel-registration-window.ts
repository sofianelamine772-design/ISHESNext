/**
 * Fenêtre des inscriptions en présentiel.
 * Fermées du 1er janvier au 29 avril inclus (heure de Paris), ouvertes le reste
 * de l'année. Pour déplacer la fermeture, modifier uniquement ces constantes.
 */
export const PRESENTIEL_CLOSED_FROM = { month: 1, day: 1 }; // 1er janvier
export const PRESENTIEL_REOPENS_ON = { month: 4, day: 30 }; // 30 avril
export const PRESENTIEL_REOPENS_LABEL = '30 avril';

function parisMonthDay(now: Date): { month: number; day: number } {
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', month: 'numeric', day: 'numeric' }).formatToParts(now);
  return {
    month: Number(parts.find((p) => p.type === 'month')?.value),
    day: Number(parts.find((p) => p.type === 'day')?.value),
  };
}

export function isPresentielRegistrationClosed(now: Date = new Date()): boolean {
  const { month, day } = parisMonthDay(now);
  const key = month * 100 + day;
  const from = PRESENTIEL_CLOSED_FROM.month * 100 + PRESENTIEL_CLOSED_FROM.day;
  const until = PRESENTIEL_REOPENS_ON.month * 100 + PRESENTIEL_REOPENS_ON.day;
  return key >= from && key < until;
}
