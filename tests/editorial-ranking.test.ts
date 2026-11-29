import { afterEach, expect, it, vi } from "vitest";
import { compareEditorialRanking, editorialRankingEvidence } from "../src/diagnostics/editorial-ranking";
import { defaultSelectionCriteria } from "../src/diagnostics/selection";
import { diagnoseRecommendation, tonightAffinityModel, tonightRanking } from "../src/domain/recommendation";
import { selectionPreferences } from "../src/domain/tonight-preferences";
import type { LocalEditorialProfile } from "../src/main/editorial-profile";
import { criteriaSchema, metadataSchema, selectionCategories, selectionSize } from "../src/shared/recommendation";

const date = "2026-11-29";
const criteria = criteriaSchema.parse(defaultSelectionCriteria);
const films = Array.from({ length: 17 }, (_, index) => ({
  id: index + 1, title: `Titre ${index + 1}`, year: 2014, originalTitle: null, aliases: index === 13 ? ["Autre titre"] : [],
  status: index >= 13 ? "seen" as const : "unknown" as const,
  metadata: metadataSchema.parse({
    genres: ["Comedy", "Horror", "Drama", "Thriller", "Science Fiction"],
    countries: ["FR"], directors: [index >= 12 ? "Camille Martin" : "Autre réalisation"],
    reputation: { source: "TMDB", average: 9, count: 500 },
  }),
}));
const profile: LocalEditorialProfile = {
  taste: {
    editorialTheses: [], tasteNuances: [], reactionsToSuggestions: [],
    filmPreferences: {
      favoritesOrStrongLikes: { comedy: ["Autre titre (2014)", "Titre 14"] }, explicitNumericRatings: [],
      disappointmentsOrWeakReactions: [],
    },
  },
  exclusions: [{ names: ["titre 2"], year: 2014, country: undefined }],
};
const exposure = { counts: new Map([[1, 1]]), saved: new Set<number>() };
const snapshot = { catalogue: films, signals: [], movies: [], round: 17, recent: new Set([3]), excludedIds: new Set([4]) };

afterEach(() => vi.unstubAllGlobals());

it("départage sur un appui vérifié, avec les mêmes scores, exclusions et candidats", () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const result = compareEditorialRanking(snapshot, films, profile, criteria, date, exposure);
  expect(result).toEqual(compareEditorialRanking(snapshot, films, profile, criteria, date, exposure));
  expect(result.coverage).toMatchObject({ resolvedFilms: 1, independentReferences: 1 });
  for (const row of result.categories) {
    expect(row).toMatchObject({ eligible: 10, sameEligibility: true, sameExclusionCauses: true, sameScores: true });
    expect(row.experimental[0]).toMatchObject({ id: 13, evidence: [{ title: "Titre 14", traits: ["réalisation : camille martin"] }] });
    expect(row.moves[0].to).toMatchObject({ id: 13 });
    expect(row.experimental.some(({ id }) => [2, 3, 4, 14].includes(id))).toBe(false);
  }
  expect(network).not.toHaveBeenCalled();
});

it("sans preuve ou sans profil, conserve la sélection de référence", () => {
  const input = { ...profile, taste: { ...profile.taste, filmPreferences: {
    ...profile.taste.filmPreferences, favoritesOrStrongLikes: { test: ["Film inconnu"] },
  } } };
  for (const local of [undefined, input]) {
    const result = compareEditorialRanking(snapshot, films, local, criteria, date, exposure);
    for (const row of result.categories) {
      expect(row.current).toEqual(row.experimental);
      expect(row.moves).toEqual([]);
    }
  }
  expect(editorialRankingEvidence(profile, films, new Set([14])).coverage.independentReferences).toBe(0);
});

it("ignore une priorité expérimentale pour toutes les autres catégories", () => {
  for (const category of Object.keys(selectionCategories) as (keyof typeof selectionCategories)[]) {
    if (category === "comedy" || category === "personal") continue;
    const args = [films, snapshot.signals, { ...criteria, selectionCategory: category }, snapshot.recent, { referenceDate: date },
      tonightAffinityModel, tonightRanking, selectionPreferences, selectionSize, undefined, exposure] as const;
    expect(diagnoseRecommendation(...args, { priority: (id) => id })).toEqual(diagnoseRecommendation(...args));
  }
});
