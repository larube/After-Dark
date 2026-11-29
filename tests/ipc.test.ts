import { describe, expect, it } from "vitest";
import { ipc } from "../src/shared/ipc";
import { selectionCategories } from "../src/shared/recommendation";

describe("contrats IPC", () => {
  it("n’accepte ni chemin depuis le renderer ni argument dans les deux canaux", () => {
    for (const route of [ipc.summary, ipc.importProfile, ipc.enrichment, ipc.collection, ipc.horrorAcquisition]) {
      expect(route.request.safeParse([]).success).toBe(true);
      expect(route.request.safeParse([undefined]).success).toBe(false);
      expect(route.request.safeParse([{ path: "/tmp/file.json" }]).success).toBe(false);
    }
  });

  it("valide uniquement un booléen pour le réglage expérimental Horreur", () => {
    expect(ipc.setHorrorAcquisition.request.parse([true])).toEqual([true]);
    expect(ipc.setHorrorAcquisition.request.parse([false])).toEqual([false]);
    for (const args of [[], ["true"], [true, "horror"], [{ enabled: true }]]) {
      expect(ipc.setHorrorAcquisition.request.safeParse(args).success).toBe(false);
    }
    expect(ipc.horrorAcquisition.response.safeParse({ ok: true, data: false }).success).toBe(true);
  });

  it("valide les huit catégories classiques et convertit le format Comédie de la PR54", () => {
    const criteria = { mood: "surprise", preferredCountries: [], requiredCountries: [],
      preferredLanguages: [], requiredLanguages: [] };
    for (const selectionCategory of Object.keys(selectionCategories)) {
      const classic = { ...criteria, selectionCategory };
      expect(ipc.recommend.request.parse([classic, false])).toEqual([classic, false]);
      const ai = { ...classic, discoveryAi: true };
      expect(ipc.recommend.request.parse([ai, false])).toEqual([ai, false]);
    }
    expect(ipc.recommend.request.parse([{ ...criteria, selectionCategory: "comedy", comedyEditorial: true }, false]))
      .toEqual([{ ...criteria, selectionCategory: "comedy", discoveryAi: true }, false]);
    for (const selectionCategory of ["editorial", "exploration", undefined]) {
      expect(ipc.recommend.request.safeParse([{ ...criteria, selectionCategory, discoveryAi: true }, false]).success).toBe(false);
    }
    expect(ipc.recommend.request.safeParse([{ ...criteria, selectionCategory: "horror", comedyEditorial: true }, false]).success).toBe(false);
  });

  it("valide et borne les mutations de retours", () => {
    const request = { action: "seen", movieId: 2, score: 0, appreciation: "  Je me suis ennuyé.  " };
    expect(ipc.saveFeedback.request.parse([request])).toEqual([{ ...request, appreciation: "Je me suis ennuyé." }]);
    for (const override of [{ score: 8.5 }, { score: 11 }, { movieId: -1 }, { appreciation: " " }, { source: "import" }]) {
      expect(ipc.saveFeedback.request.safeParse([{ ...request, ...override }]).success).toBe(false);
    }
    expect(ipc.saveFeedback.request.safeParse([{ action: "intention", movieId: 2, intention: "invented" }]).success).toBe(false);
    expect(ipc.saveFeedback.request.safeParse([{ action: "undo_seen", movieId: 2 }]).success).toBe(true);
    expect(ipc.saveFeedback.request.safeParse([{ action: "undo_seen", movieId: 2, status: "unseen" }]).success).toBe(false);
    expect(ipc.deferViewing.request.safeParse([2]).success).toBe(true);
    expect(ipc.deferViewing.request.safeParse([0]).success).toBe(false);
    expect(ipc.saveFeedback.response.parse({ ok: false, error: "Requête refusée." })).toEqual({ ok: false, error: "Requête refusée." });
  });

  it("limite les demandes d’affiche à un identifiant de film et accepte une image absente", () => {
    expect(ipc.recommendationPoster.request.safeParse([12]).success).toBe(true);
    expect(ipc.recommendationPoster.request.safeParse(["/poster.jpg"]).success).toBe(false);
    expect(ipc.recommendationPoster.request.safeParse([12, "https://example.org/image.jpg"]).success).toBe(false);
    expect(ipc.recommendationPoster.response.safeParse({ ok: true, data: null }).success).toBe(true);
  });

  it("valide les réponses, y compris une annulation, et rejette les champs superflus", () => {
    const summary = { movies: 6, seen: 4, unseen: 1, evaluated: 4, favorites: [] };
    expect(ipc.summary.response.safeParse({ ok: true, data: summary }).success).toBe(true);
    expect(ipc.summary.response.safeParse({ ok: true, data: { ...summary, seen: -1 } }).success).toBe(false);
    expect(ipc.summary.response.safeParse({ ok: true, data: { ...summary, filename: "/tmp/test" } }).success).toBe(false);
    expect(ipc.importProfile.response.safeParse({ ok: true, data: { status: "cancelled" } }).success).toBe(true);
    expect(ipc.importProfile.response.safeParse({ ok: true, data: { status: "completed" } }).success).toBe(false);
    expect(ipc.importProfile.response.safeParse({ ok: false, error: "Import impossible" }).success).toBe(true);
  });
});
