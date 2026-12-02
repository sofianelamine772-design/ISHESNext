import { isPresentielRegistrationClosed } from '@/lib/presentiel-registration-window';

describe('fenêtre des inscriptions présentiel', () => {
  it('ouvertes en décembre (y compris le 31 au soir, heure de Paris)', () => {
    expect(isPresentielRegistrationClosed(new Date('2026-11-30T12:00:00Z'))).toBe(false);
    expect(isPresentielRegistrationClosed(new Date('2026-12-02T12:00:00Z'))).toBe(false);
    expect(isPresentielRegistrationClosed(new Date('2026-12-31T22:59:00Z'))).toBe(false); // 23h59 Paris
  });
  it('fermées du 1er janvier (minuit Paris) au 29 avril', () => {
    expect(isPresentielRegistrationClosed(new Date('2026-12-31T23:00:00Z'))).toBe(true); // 1er janv. 00h00 Paris
    expect(isPresentielRegistrationClosed(new Date('2027-02-15T12:00:00Z'))).toBe(true);
    expect(isPresentielRegistrationClosed(new Date('2027-04-29T12:00:00Z'))).toBe(true);
  });
  it('rouvertes le 30 avril', () => {
    expect(isPresentielRegistrationClosed(new Date('2027-04-30T08:00:00Z'))).toBe(false);
    expect(isPresentielRegistrationClosed(new Date('2027-09-01T08:00:00Z'))).toBe(false);
  });
});
