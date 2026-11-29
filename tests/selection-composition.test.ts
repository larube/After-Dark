import { describe, expect, it } from "vitest";
import { compositionWinner as pick } from "../src/domain/selection-composition";
import { affinityDetails, buildAffinity } from "../src/domain/affinity";
import { explorationPicker, explorationReferences, explorationSupport } from "../src/domain/exploration";
import { diagnoseRecommendation, recommend, tonightAffinityModel, tonightRanking, type Film } from "../src/domain/recommendation";
import { selectionPreferences, tonightDefaults } from "../src/domain/tonight-preferences";
import { criteriaSchema, metadataSchema, recentSelectionLimit } from "../src/shared/recommendation";

const criteria = criteriaSchema.parse({ mood: "surprise", selectionCategory: "personal", preferredCountries: [], requiredCountries: [], preferredLanguages: [], requiredLanguages: [] });
const film = (id: number, year: number | null, countries: string[] = []): Film => ({
  id, title: String(id), year, metadata: metadataSchema.parse({
    countries, minutes: 110, reputation: { source: "TMDB", average: 8.4, count: 900 },
  }),
});
const row = (film: Film, score = 2) => ({ candidate: { film }, score });
const compositionWinner = (rows: ReturnType<typeof row>[], selected: { film: Film }[], filters: typeof criteria) =>
  pick(rows, selected, filters, tonightDefaults.repeatedDecadePenalty);
const old = [film(10, 1977), film(11, 1979)].map((film) => ({ film }));
const dutch = [film(12, 2001, ["NL"]), film(13, 2002, ["NL"])].map((film) => ({ film }));

it("diversifie Exploration entre inédits et reproduit le choix à graine égale", () => {
  const a = film(1, 2000, ["FR"]);
  a.metadata = { ...a.metadata, genres: ["Thriller"], directors: ["A"] };
  const similar = { ...a, id: 2 };
  const different = film(3, 1990, ["FR", "JP"]);
  different.metadata = { ...different.metadata, genres: ["Drame"], directors: ["B"] };
  const old = { ...different, id: 4, year: 2010 };
  const history = { counts: new Map([[4, 1]]), saved: new Set<number>(), sessionSeed: "exploration-a" };
  const pool = [similar, different, old];
  const input = pool.map(({ id }) => ({ id, preference: 0, avoided: 0, affinity: 1, supported: true }));
  const run = () => {
    const picker = explorationPicker([a, ...pool], history, 0.2);
    expect(picker.choose([{ ...input[0], id: a.id }])).toBe(a.id);
    return [picker.choose(input), picker.choose(input.filter(({ id }) => id !== 3))];
  };
  expect(run()).toEqual([3, 2]);
  expect(run()).toEqual([3, 2]);
});

it("privilégie l’appui personnel en Exploration et réserve les audaces à une affinité comparable", () => {
  const films = Array.from({ length: 11 }, (_, id) => film(id, 2000 + id, id < 7 ? ["FR"] : ["JP"]));
  const candidates = films.map(({ id }) => ({
    id, preference: 0, avoided: 0, affinity: id === 10 ? 0.8 : 1.2, supported: id < 8,
  }));
  const picker = explorationPicker(films, undefined, 0.2);
  const picked = new Set<number>();
  for (let i = 0; i < 10; i++) {
    const id = picker.choose(candidates.filter((candidate) => !picked.has(candidate.id)))!;
    if (i < 7) expect(id).toBeLessThan(8);
    else if (i < 9) expect([8, 9]).toContain(id);
    else expect(id).toBeLessThan(8);
    picked.add(id);
  }
});

it("exige des appréciations réelles pour citer un thème et refuse de remplir avec la seule réputation", () => {
  const target = film(1, 2000, ["FR"]);
  target.metadata = { ...target.metadata, genres: ["Thriller"], synopsis: "Une enquête prend un détour imprévu.",
    keywords: ["future", "time travel"] };
  const sources = ["future", "time travel", "time travel"].map((keyword, index) => ({
    film: { ...film(index + 2, 2000), metadata: metadataSchema.parse({ keywords: [keyword] }) },
    ratings: [{ numeric: 9 }], spontaneous: false, memorable: false, rewatch: false,
  }));
  const affinity = affinityDetails(target, buildAffinity(sources));
  expect(explorationSupport(affinity, explorationReferences(sources.slice(0, 2)))).toBeUndefined();
  expect(explorationSupport(affinity, explorationReferences(sources))).toBe("Mot-clé « voyage dans le temps » partagé avec 2 films que tu as appréciés.");
  const request = { ...criteria, selectionCategory: "exploration" as const };
  const policy = { referenceDate: "2026-11-29" };
  expect(recommend([target], [], request, new Set(), policy, tonightAffinityModel, tonightRanking, selectionPreferences))
    .toMatchObject({ films: [], status: "no-match" });
  expect(recommend([target], [], criteria, new Set(), policy, tonightAffinityModel, tonightRanking, selectionPreferences).films).toHaveLength(1);
});

describe("composition de Sélection", () => {
  it("privilégie un film moderne comparable à partir du troisième film ancien", () => {
    const rows = [row(film(1, 1979)), row(film(2, null), 1.9), row(film(3, 1980), 1.8)];
    expect(compositionWinner(rows, old, criteria)).toBe(2);
    expect(compositionWinner(rows, old.slice(0, 1), criteria)).toBe(0);
    expect(compositionWinner(rows.slice(0, 2), old, criteria)).toBe(0);
  });

  it("préserve un classique nettement mieux classé ou seul admissible", () => {
    const rows = [row(film(1, 1979), 3), row(film(2, 1980), 2)];
    expect(compositionWinner(rows, old, criteria)).toBe(0);
    expect(compositionWinner(rows.slice(0, 1), old, criteria)).toBe(0);
  });

  it("favorise un pays documenté différent, avec une voix répartie entre coproducteurs", () => {
    const rows = [row(film(1, 2004, ["NL"])), row(film(2, 2004), 1.99), row(film(3, 2004, ["NL", "BE"]), 1.95), row(film(4, 2004, ["BE"]), 1.9)];
    expect(compositionWinner(rows, dutch, criteria)).toBe(3);
    expect(compositionWinner(rows.slice(0, 3), dutch, criteria)).toBe(2);
    expect(compositionWinner(rows.slice(0, 2), dutch, criteria)).toBe(0);
    expect(compositionWinner(rows, [dutch[0], { film: film(5, 2003, ["NL", "BE"]) }], criteria)).toBe(2);
    expect(compositionWinner(rows, dutch, { ...criteria, preferredCountries: ["NL"] })).toBe(0);
    expect(compositionWinner(rows, dutch, { ...criteria, requiredCountries: ["NL"] })).toBe(0);
    expect(compositionWinner([rows[0], row(film(6, 1978, ["BE"]), 1.9)], dutch, criteria)).toBe(0);
    expect(compositionWinner([rows[0], row(film(7, 2005, ["BE"]), 1)], dutch, criteria)).toBe(0);
  });

  it("préserve les étapes d’admissibilité, les contraintes et la rotation", () => {
    const catalogue = Array.from({ length: 37 }, (_, index) => film(index + 1, index < 8 ? 1978 : 1999, index % 3 < 2 ? ["NL"] : ["BE"]));
    catalogue[0].status = "seen";
    catalogue[1].dismissed = true;
    const policy = { referenceDate: "2026-11-27", excludedIds: new Set([3]) };
    const run = (recent: number[], preferences = selectionPreferences, filters = criteria) =>
      diagnoseRecommendation(catalogue, [], filters, new Set(recent), policy, tonightAffinityModel, tonightRanking, preferences, 10);
    const before = run([], tonightDefaults);
    const after = run([]);
    expect(after.exclusions).toEqual(before.exclusions);
    const unselected = (trace: typeof before) => trace.base.map((row) => ({ ...row, selectedRank: null }));
    expect(unselected(after)).toEqual(unselected(before));
    expect(after.result.films.filter(({ year }) => year === 1978)).toHaveLength(2);
    expect(after.steps.some(({ composition }) => composition)).toBe(true);
    expect(recommend(catalogue, [], criteria, new Set(), policy, tonightAffinityModel, tonightRanking, selectionPreferences, 10)).toEqual(after.result);
    const ids = after.result.films.map(({ id }) => id);
    expect(ids.every((id) => id > 3)).toBe(true);
    const next = run(ids).result.films.map(({ id }) => id);
    const third = run([...next, ...ids].slice(0, recentSelectionLimit));
    expect(next).toHaveLength(10);
    expect(next.some((id) => ids.includes(id))).toBe(false);
    expect(third.result.films.some(({ id }) => [...ids, ...next].includes(id))).toBe(false);
    expect(run(catalogue.slice(0, -4).map(({ id }) => id)).result.films).toHaveLength(4);
    const required = run([], selectionPreferences, { ...criteria, requiredCountries: ["NL"] });
    expect(required.result.films).toHaveLength(10);
    expect(required.result.films.every(({ metadata }) => metadata.countries.includes("NL"))).toBe(true);
  });

  it("laisse compléter une sélection quand le vivier est dominé par les classiques ou un seul pays", () => {
    const catalogue = Array.from({ length: 10 }, (_, index) => film(index + 1, 1978, ["NL"]));
    expect(recommend(catalogue, [], criteria, new Set(), { referenceDate: "2026-11-27" },
      tonightAffinityModel, tonightRanking, selectionPreferences, 10).films).toHaveLength(10);
  });
});

describe("renouvellement de Sélection", () => {
  const history = { counts: new Map([[1, 1], [2, 3], [5, 18]]), saved: new Set([2]) };
  it("préfère un inédit comparable, protège un film conservé et garde les exclusions", () => {
    const catalogue = [
      film(1, 1998, ["NL"]), film(2, 1998, ["NL"]), film(3, 1998, ["NL"]), film(4, 1998, ["BE"]),
      { ...film(5, 1998, ["NL"]), dismissed: true }, { ...film(6, 1998, ["NL"]), status: "seen" as const }, film(7, 1998, ["NL"]),
    ];
    const filters = { ...criteria, requiredCountries: ["NL"] };
    const policy = { referenceDate: "2026-11-28", excludedIds: new Set([7]) };
    const run = (recent: number[], exposure?: typeof history) =>
      diagnoseRecommendation(catalogue, [], filters, new Set(recent), policy, tonightAffinityModel, tonightRanking, selectionPreferences, 10, undefined, exposure);
    const before = run([]);
    const after = run([], history);
    expect(before.exclusions).toEqual(after.exclusions);
    expect(before.result.films.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(after.result.films.map(({ id }) => id)).toEqual([2, 3, 1]);
    expect(after.steps[0].ranking[0].exposurePenalty).toBeUndefined();
    expect(after.steps[0].ranking.find(({ id }) => id === 1)?.exposurePenalty).toBeCloseTo(0.175);
    expect(run([2], history).result.films.map(({ id }) => id)).toEqual([3, 1]);
  });

  it("borne le coût et conserve le meilleur film si l’écart est important", () => {
    const catalogue = [film(1, 1998), film(2, 1998)];
    catalogue[1].metadata.reputation = { source: "TMDB", average: 7.5, count: 80 };
    const trace = diagnoseRecommendation(catalogue, [], criteria, new Set(), { referenceDate: "2026-11-28" },
      tonightAffinityModel, tonightRanking, selectionPreferences, 10, undefined, {
        counts: new Map([[1, 12]]), saved: new Set(),
      });
    expect(trace.result.films[0].id).toBe(1);
    expect(trace.steps[0].ranking[0].exposurePenalty).toBeCloseTo(0.525);
  });
});
