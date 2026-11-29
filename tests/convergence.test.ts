import { describe, expect, it } from "vitest";
import { defaultSelectionCriteria } from "../src/diagnostics/selection";
import { convergenceEvidence, reserveConvergenceFilms } from "../src/diagnostics/convergence";
import { affinityDetails, buildAffinity, catalogueFrequency } from "../src/domain/affinity";
import { diagnoseRecommendation, holdoutInputs, recommend, tonightAffinityModel, tonightRanking, type Film, type Signal } from "../src/domain/recommendation";
import { selectionPreferences } from "../src/domain/tonight-preferences";
import { criteriaSchema, metadataSchema } from "../src/shared/recommendation";

const film = (id: number, metadata: object = {}): Film => ({
  id, title: String(id), year: 2000, metadata: metadataSchema.parse(metadata),
});
const rate = (film: Film, numeric: number): Signal => ({
  film, ratings: [{ numeric }], spontaneous: false, memorable: false, rewatch: false,
});

describe("convergence hors production", () => {
  it("distingue la provenance de deux traits que 1.9.0 agrège à l’identique", () => {
    const a = film(1, { directors: ["A"], keywords: ["X"] });
    const b = film(2, { directors: ["B"] });
    const c = film(3, { keywords: ["Y"] });
    const first = film(4, a.metadata);
    const second = film(5, { directors: ["B"], keywords: ["Y"] });
    const catalogue = [a, b, c, first, second];
    const signals = [rate(a, 10), rate(b, 10), rate(c, 10)];
    const traits = buildAffinity(signals, undefined, true);
    const frequency = catalogueFrequency(catalogue);
    expect(affinityDetails(first, traits, "personal", frequency).score)
      .toBe(affinityDetails(second, traits, "personal", frequency).score);
    const evidence = convergenceEvidence(catalogue, signals);
    expect(evidence.get(4)?.pair).toBeUndefined();
    expect(evidence.get(5)?.pair?.map(({ id }) => id)).toEqual([2, 3]);
  });

  it("exige deux films sources et deux familles, avec un seul mot-clé par appui", () => {
    const metadata = { directors: ["A"], keywords: ["X", "Y"] };
    const candidate = film(4, metadata);
    const a = film(1, metadata);
    const b = film(2, { keywords: metadata.keywords });
    const catalogue = [a, b, candidate, film(3)];
    expect(convergenceEvidence(catalogue, [rate(a, 10)]).get(4)?.pair).toBeUndefined();
    expect(convergenceEvidence(catalogue, [rate(b, 10), rate(film(3, { keywords: ["Y"] }), 10)]).get(4)?.pair).toBeUndefined();
    const signals = [rate(a, 10), rate(b, 9)];
    const evidence = convergenceEvidence(catalogue, signals).get(4);
    expect(evidence?.pair?.map(({ id, family }) => [id, family])).toEqual([[1, "director"], [2, "keyword"]]);
    expect(convergenceEvidence(catalogue, [...signals].reverse()).get(4)).toEqual(evidence);
  });

  it("atténue les traits fréquents et conserve un contre-signal, même isolé", () => {
    const a = film(1, { directors: ["A"] });
    const b = film(2, { keywords: ["X"] });
    const negative = film(3, { keywords: ["X"] });
    const candidate = film(4, { directors: ["A"], keywords: ["X"] });
    const catalogue = [a, b, negative, candidate, ...Array.from({ length: 10 }, (_, i) => film(i + 10))];
    const positives = [rate(a, 10), rate(b, 10)];
    const before = convergenceEvidence(catalogue, positives).get(4)!;
    const after = convergenceEvidence(catalogue, [...positives, rate(negative, 2)]).get(4)!;
    expect(after.support).toBe(before.support);
    expect(after.contrary?.id).toBe(3);
    expect(after.priority).toBeLessThan(before.priority);
    const common = catalogue.map((item) => ({ ...item, metadata: { ...item.metadata, keywords: ["X"] } }));
    expect(convergenceEvidence(common, positives).get(4)!.support).toBeLessThan(before.support);
  });

  it("réserve les appréciations reconnues et retire intégralement leurs signaux", () => {
    const rejected = { ...film(5), dismissed: true };
    const signals = [rate(film(1), 9), rate(film(2), 7), rate(film(3), 2),
      { ...rate(film(4), 10), ratings: [], spontaneous: true }, rate(rejected, 2)];
    const reserved = reserveConvergenceFilms(signals);
    expect(reserveConvergenceFilms([...signals].reverse())).toEqual(reserved);
    expect(reserved.map(({ id, group }) => [id, group])).toEqual([[1, "apprecie"], [2, "mitige"], [3, "negatif"]]);
    const ids = new Set(reserved.map(({ id }) => id));
    const catalogue = signals.map(({ film }) => ({ ...film, status: "seen" as const }));
    const { candidates, training } = holdoutInputs(catalogue, signals, ids);
    expect(training.map(({ film }) => film.id)).toEqual([4, 5]);
    expect(candidates.map(({ status }) => status)).toEqual(["unknown", "unknown", "unknown", "seen", "seen"]);
    expect(candidates[4].dismissed).toBe(true);
  });

  it("préserve le moteur sans priorité et ne repêche ni exclu ni exposé au-delà de la marge", () => {
    const metadata = { minutes: 110, reputation: { source: "TMDB", average: 8.4, count: 900 } };
    const catalogue = [film(1, metadata), film(2, metadata), film(3, metadata), film(4, metadata),
      { ...film(5, metadata), dismissed: true }, { ...film(6, metadata), status: "seen" as const }, film(7, metadata)];
    const criteria = criteriaSchema.parse({ ...defaultSelectionCriteria, selectionCategory: "personal" });
    const recent = new Set([4]);
    const policy = { referenceDate: "2026-11-29", excludedIds: new Set([7]) };
    const exposure = { counts: new Map([[3, 3]]), saved: new Set<number>() };
    const signals: Signal[] = [];
    const args = [catalogue, signals, criteria, recent, policy, tonightAffinityModel, tonightRanking, selectionPreferences, 10] as const;
    const reference = diagnoseRecommendation(...args, undefined, exposure);
    expect(reference.result).toEqual(recommend(...args, exposure));
    const changed = diagnoseRecommendation(...args, undefined, exposure, (id) => id);
    expect(changed.exclusions).toEqual(reference.exclusions);
    expect(changed.result.films.map(({ id }) => id)).toEqual([2, 1, 3]);
    expect(diagnoseRecommendation(...args, undefined, exposure, () => 0)).toEqual(reference);
  });
});
