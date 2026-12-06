/// <reference types="jest" />
import { resolveScolariteAssignTarget } from "@/lib/scolarite-assign";

const tarbiya = { id: "ins-tarbiya", formation_id: "f-tarbiya", status: "actif", classType: "distanciel" };
const tajwid = { id: "ins-tajwid", formation_id: "f-tajwid", status: "actif", classType: "distanciel" };
const arabe = { id: "ins-arabe", formation_id: "f-arabe", status: "actif", classType: "distanciel" };

describe("resolveScolariteAssignTarget", () => {
  it("remplace la formation choisie au lieu d’en ajouter une", () => {
    expect(resolveScolariteAssignTarget({
      inscriptionId: tarbiya.id,
      yearInscriptions: [tarbiya, tajwid, arabe],
      targetFormationId: "f-tarbiya-autre",
      targetClassType: "distanciel",
    })).toEqual({ mode: "update", inscriptionId: tarbiya.id });
  });

  it("met à jour la même formation si on ne précise pas l’inscription", () => {
    expect(resolveScolariteAssignTarget({
      yearInscriptions: [tarbiya, tajwid, arabe],
      targetFormationId: "f-tajwid",
      targetClassType: "distanciel",
    })).toEqual({ mode: "update", inscriptionId: tajwid.id });
  });

  it("n’ajoute une classe que si c’est une nouvelle formation distanciel", () => {
    expect(resolveScolariteAssignTarget({
      yearInscriptions: [tarbiya, tajwid, arabe],
      targetFormationId: "f-nouvelle",
      targetClassType: "distanciel",
    })).toEqual({ mode: "insert" });
  });
});

import { computeTransferExpectedAmount } from '@/lib/scolarite-assign';

describe('computeTransferExpectedAmount (changement de formation)', () => {
  it('garde la remise déjà accordée (code promo −100 € : 649→549, nouvelle formation à 399 → 299)', () => {
    expect(computeTransferExpectedAmount({ oldExpected: 549, oldCatalogPrice: 649, newCatalogPrice: 399 })).toBe(299);
  });
  it('sans remise : nouveau tarif plein', () => {
    expect(computeTransferExpectedAmount({ oldExpected: 399, oldCatalogPrice: 399, newCatalogPrice: 649 })).toBe(649);
  });
  it('ancien tarif inconnu : nouveau tarif', () => {
    expect(computeTransferExpectedAmount({ oldExpected: null, oldCatalogPrice: null, newCatalogPrice: 349 })).toBe(349);
  });
  it('jamais négatif, et rien si le nouveau tarif est inconnu', () => {
    expect(computeTransferExpectedAmount({ oldExpected: 0, oldCatalogPrice: 649, newCatalogPrice: 399 })).toBe(0);
    expect(computeTransferExpectedAmount({ oldExpected: 549, oldCatalogPrice: 649, newCatalogPrice: 0 })).toBeUndefined();
  });
});
