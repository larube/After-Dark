import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { openDatabase } from "../src/db/client";
import { saveFeedback } from "../src/db/feedback";
import { cacheFilm, readCatalogue } from "../src/db/recommendations";
import { affinityDetails, buildAffinity, catalogueFrequency } from "../src/domain/affinity";
import type { Film } from "../src/domain/recommendation";
import { verifyDirector } from "../src/diagnostics/discovery-credits";
import { comparePersonalDiscovery, experimentBudget } from "../src/diagnostics/personal-discovery";
import { prepareDiscoveryBallot, renderDiscoveryBallot, revealDiscoveryBallot } from "../src/diagnostics/personal-discovery-blind";
import { TmdbClient, type TmdbFilm } from "../src/main/tmdb";
import { criteriaSchema, metadataSchema } from "../src/shared/recommendation";

const date = "2026-11-28";
const criteria = criteriaSchema.parse({ mood: "surprise", preferredCountries: [], preferredLanguages: [], requiredCountries: [], requiredLanguages: [] });
const remote = (id: number): TmdbFilm => ({
  tmdbId: id, title: `Film ${id}`, aliases: [], year: 2000, releaseYears: [2000], fetchedAt: date + "T00:00:00Z",
  directorIds: [99],
  metadata: metadataSchema.parse({ directors: ["Camille Martin"], genres: ["Thriller"], minutes: 110,
    countries: ["FR"], reputation: { source: "TMDB", average: 8.5, count: 500 } }),
});

it("atténue les tags de format sans réduire les associations négatives, les réalisateurs ou les genres", () => {
  const movie = (id: number, keywords: string[]): Film => ({ id, title: String(id), year: 2000,
    metadata: metadataSchema.parse({ directors: ["Camille Martin"], genres: ["Thriller"], keywords }) });
  const one = movie(1, ["remake", "investigation ferroviaire"]);
  const two = movie(2, ["remake", "investigation ferroviaire"]);
  const negative = movie(3, ["cruauté"]);
  const sample = movie(4, ["remake", "investigation ferroviaire", "cruauté"]);
  const frequency = catalogueFrequency([one, two, negative, sample, ...Array.from({ length: 70 }, (_, i) => movie(i + 5, []))]);
  const traits = buildAffinity([one, two, negative].map((film) => ({
    film, ratings: [{ numeric: film.id === 3 ? 2 : 8.5 }], spontaneous: false, memorable: false, rewatch: false,
  })), undefined, true);
  const baseline = affinityDetails(sample, traits, "personal", frequency);
  const experiment = affinityDetails(sample, traits, "specificity", frequency);
  const at = (list: typeof baseline, label: string) => list.matches.find((match) => match.label === label)!.contribution;
  expect(at(experiment, "remake")).toBeCloseTo(at(baseline, "remake") * 0.25);
  expect(at(experiment, "investigation ferroviaire")).toBe(at(baseline, "investigation ferroviaire"));
  expect(at(baseline, "cruauté")).toBeLessThan(0);
  for (const label of ["cruauté", "Camille Martin", "Thriller"]) expect(at(experiment, label)).toBe(at(baseline, label));
  expect(experiment.score).toBeLessThan(baseline.score);
});

it("vérifie le film, l’année, le nom et l’absence d’ambiguïté dans les crédits", () => {
  const film = remote(1);
  const anchor = { id: 1, year: 2000, titles: ["Film 1"], director: "camille martin" };
  expect(verifyDirector(film, anchor)?.id).toBe(99);
  expect(verifyDirector(film, { ...anchor, id: 2 })).toBeUndefined();
  expect(verifyDirector(film, { ...anchor, year: 2001 })).toBeUndefined();
  expect(verifyDirector(film, { ...anchor, titles: ["Autre film"] })).toBeUndefined();
  expect(verifyDirector(film, { ...anchor, director: "autre nom" })).toBeUndefined();
  expect(verifyDirector({ ...film, directorIds: [99, 100] }, anchor)).toBeUndefined();
});

it("isole les bras, respecte les budgets et masque l’origine des films jusqu’au vote complet", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ad-personal-discovery-"));
  const snapshot = join(directory, "profile.sqlite");
  const { db, close } = await openDatabase(snapshot, "drizzle");
  try {
    await cacheFilm(db, remote(1));
    for (const id of [20, 21]) await cacheFilm(db, { ...remote(id), directorIds: undefined });
    const { movies } = await readCatalogue(db);
    for (const { id, tmdbId } of movies) {
      if (tmdbId === 20 || tmdbId === 21) await saveFeedback(db, { movieId: id, action: "seen", score: 9, appreciation: null });
    }
  } finally {
    close();
  }
  try {
    const original = await readFile(snapshot);
    const client = new TmdbClient("fake", vi.fn<typeof fetch>().mockRejectedValue(new Error("unexpected")), () => new Date(date));
    vi.spyOn(client, "discover").mockImplementation(async (_criteria, _round, observed, _year, limits) => {
      limits?.onAttempt?.();
      observed?.({ parameters: {}, listed: 2, forwarded: 2, ids: [2, 3] });
      return [2, 3];
    });
    const discover = vi.spyOn(client, "discoverPage").mockResolvedValue([4, 5]);
    vi.spyOn(client, "film").mockImplementation(async (id) => remote(id));
    const report = await comparePersonalDiscovery({ snapshot, date, criteria, categories: ["personal"], sessions: 2, client: async () => client });
    expect(await readFile(snapshot)).toEqual(original);
    for (const { arm, facts, rounds } of report.results) {
      expect(facts.catalogue).toBe(3);
      expect(rounds.every(({ pages, details }) => pages <= experimentBudget.pages && details <= experimentBudget.details)).toBe(true);
      expect(rounds[0].films.every(({ key }) => !key.startsWith(arm === "acquisition" ? "tmdb:2" : "tmdb:4"))).toBe(true);
      if (arm === "affinity" || arm === "fixed-reference") expect(rounds.every(({ pages, details, newFilms }) => !pages && !details && !newFilms)).toBe(true);
    }
    const acquisition = report.results.find(({ arm }) => arm === "acquisition")!;
    expect(acquisition.creditsRestored).toBe(2);
    expect(acquisition.restoredDirectorSources).toBe(1);
    expect(acquisition.rounds.map(({ creditCalls }) => creditCalls)).toEqual([2, 0]);
    expect(discover.mock.calls.some(([query]) => query.with_crew === "99")).toBe(true);
    const ballot = prepareDiscoveryBallot(report, "repeatable");
    expect(ballot).toEqual(prepareDiscoveryBallot(report, "repeatable"));
    expect(ballot.cards).toHaveLength(4);
    const html = await renderDiscoveryBallot(ballot, async () => undefined);
    expect(html).toContain("Synopsis indisponible.");
    for (const excluded of ["network-reference", "acquisition", "commonRank", "score", "affinity"]) expect(html).not.toContain(excluded);
    const responses = { session: ballot.manifest.session, diversity: "moyenne", repetition: "non",
      answers: Object.fromEntries(ballot.cards.map(({ id }, index) => [id, { vote: index === 0 ? "deja_vu" : "envie", unknown: true }])) };
    expect(() => revealDiscoveryBallot(ballot.manifest, { ...responses, answers: {} })).toThrow(/complet/);
    const revealed = revealDiscoveryBallot(ballot.manifest, responses);
    expect(revealed.results.reduce((total, { unknownInterested }) => total + unknownInterested, 0)).toBe(3);
    expect(revealed.results.reduce((total, { unseen }) => total + unseen, 0)).toBe(3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
