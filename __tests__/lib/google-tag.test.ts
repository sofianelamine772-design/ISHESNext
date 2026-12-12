import { COOKIE_CONSENT_KEY, buildConsent } from '@/lib/cookie-consent';
import {
  GOOGLE_ADS_CONVERSION_LABELS,
  GOOGLE_ADS_ID,
  GA_MEASUREMENT_ID,
  __resetGoogleTagForTests,
  applyGoogleConsent,
  consentSignals,
  sendAdsConversion,
} from '@/lib/google-tag';

// Navigateur minimal (pas de jsdom dans le projet).
type FakeScript = { id: string; src: string; async: boolean };
const scripts: FakeScript[] = [];
const storage = new Map<string, string>();
const fakeWindow = {
  dataLayer: undefined as unknown[] | undefined,
  gtag: undefined as unknown,
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  },
};
const g = globalThis as unknown as { window?: unknown; document?: unknown };

const layer = () => (fakeWindow.dataLayer || []).map((a) => Array.from(a as ArrayLike<unknown>));
const store = (c: { analytics: boolean; ads: boolean }) =>
  storage.set(COOKIE_CONSENT_KEY, JSON.stringify(buildConsent(c)));

beforeEach(() => {
  __resetGoogleTagForTests();
  scripts.length = 0;
  storage.clear();
  fakeWindow.dataLayer = undefined;
  fakeWindow.gtag = undefined;
  g.window = fakeWindow;
  g.document = {
    getElementById: (id: string) => scripts.find((x) => x.id === id) ?? null,
    createElement: () => ({ id: '', src: '', async: false }),
    head: { appendChild: (x: FakeScript) => void scripts.push(x) },
  };
  GOOGLE_ADS_CONVERSION_LABELS.purchase = 'ACHAT';
  GOOGLE_ADS_CONVERSION_LABELS.whatsapp = '';
});

afterAll(() => {
  delete g.window;
  delete g.document;
});

describe('mode de consentement v2', () => {
  it('traduit le choix en 4 signaux', () => {
    expect(consentSignals(null)).toEqual({
      ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied',
    });
    expect(consentSignals({ analytics: false, ads: true })).toEqual({
      ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'denied',
    });
  });

  it('sans consentement : aucun script Google, rien dans dataLayer', () => {
    applyGoogleConsent(null);
    applyGoogleConsent({ analytics: false, ads: false });
    expect(scripts).toHaveLength(0);
    expect(layer()).toEqual([]);
  });

  it('après acceptation : default denied, puis update granted, puis chargement et config', () => {
    applyGoogleConsent({ analytics: true, ads: true });
    const l = layer();
    expect(l[0]).toEqual(['consent', 'default', consentSignals(null)]);
    expect(l[1]).toEqual(['consent', 'update', consentSignals({ analytics: true, ads: true })]);
    expect(l[2][0]).toBe('js');
    expect(l).toContainEqual(['config', GA_MEASUREMENT_ID]);
    expect(l).toContainEqual(['config', GOOGLE_ADS_ID]);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toContain(`googletagmanager.com/gtag/js?id=${GOOGLE_ADS_ID}`);
  });

  it('retrait du consentement : update denied, sans recharger ni reconfigurer', () => {
    applyGoogleConsent({ analytics: true, ads: true });
    const before = layer().length;
    applyGoogleConsent({ analytics: false, ads: false });
    const l = layer();
    expect(l).toHaveLength(before + 1);
    expect(l[l.length - 1]).toEqual(['consent', 'update', consentSignals(null)]);
    expect(scripts).toHaveLength(1);
  });

  it('analytics seul : Google Ads non configuré', () => {
    applyGoogleConsent({ analytics: true, ads: false });
    expect(layer()).not.toContainEqual(['config', GOOGLE_ADS_ID]);
    applyGoogleConsent({ analytics: true, ads: true });
    expect(layer().filter((a) => a[0] === 'config')).toHaveLength(2);
  });
});

describe('conversions Google Ads', () => {
  it("n'envoie rien sans consentement publicité", () => {
    store({ analytics: true, ads: false });
    expect(sendAdsConversion('purchase', { value: 349, transactionId: 'cs_live_x' })).toBe(false);
    expect(layer()).toEqual([]);
  });

  it("n'envoie rien tant que le libellé n'est pas configuré", () => {
    store({ analytics: true, ads: true });
    expect(sendAdsConversion('whatsapp')).toBe(false);
  });

  it('envoie l’achat avec montant, devise et identifiant, une seule fois', () => {
    store({ analytics: true, ads: true });
    expect(sendAdsConversion('purchase', { value: 349, transactionId: 'cs_live_x' })).toBe(true);
    expect(sendAdsConversion('purchase', { value: 349, transactionId: 'cs_live_x' })).toBe(false);
    const events = layer().filter((a) => a[0] === 'event');
    expect(events).toEqual([
      ['event', 'conversion', { send_to: `${GOOGLE_ADS_ID}/ACHAT`, value: 349, currency: 'EUR', transaction_id: 'cs_live_x' }],
    ]);
  });
});
