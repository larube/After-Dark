import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/db/client";
import { enrichmentQueue } from "../src/db/enrichment";
import { enrichNext } from "../src/main/enrichment";
import { setFranchisePreference } from "../src/db/franchises";
import { engineVersion, recommend, tonightAffinityModel, tonightRanking } from "../src/domain/recommendation";
import { saveFeedback } from "../src/db/feedback";
import { cacheFilm, readCatalogue, readSelectionExposure } from "../src/db/recommendations";
import { moodSessions, recommendationHistory } from "../src/db/schema";
import { importProfile } from "../src/import/profile";
import { recommendationPoster } from "../src/main/posters";
import { compareTonightAffinity } from "../src/diagnostics/tonight-affinity";
import { writeTonightDiagnostic, type TonightDiagnostic } from "../src/diagnostics/tonight";
import { readHorrorAcquisition, saveHorrorAcquisition } from "../src/main/horror-acquisition";
import { localEditorial, type EditorialProvider } from "../src/main/editorial-provider";
import { findTonight } from "../src/main/recommend";
import { discoveryQueries, TmdbClient, TmdbError, type TmdbFilm } from "../src/main/tmdb";
import { criteriaSchema, metadataSchema, recommendationSchema, selectionCategories, type SelectionCategory } from "../src/shared/recommendation";

const criteria = criteriaSchema.parse({
  mood: "tension", preferredCountries: [], requiredCountries: [],
  preferredLanguages: [], requiredLanguages: [],
});
const now = new Date("2026-07-13T00:00:00Z");
const remote: TmdbFilm = {
  title: "Premier Contact", originalTitle: "Arrival", year: 2016, aliases: ["Arrival"], tmdbId: 329865,
  imdbId: "tt2543164", releaseYears: [2016], fetchedAt: now.toISOString(),
  metadata: metadataSchema.parse({ countries: ["US"], minutes: 116, language: "en", directors: ["Denis Villeneuve"],
    reputation: { source: "TMDB", average: 8, count: 500 } }),
};
const mockResponse = (value: unknown) => Response.json(value);
let folder: string;
let database: Awaited<ReturnType<typeof openDatabase>>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "after-dark-discovery-"));
  database = await openDatabase(join(folder, "cinema.sqlite"), resolve("drizzle"));
});

afterEach(async () => {
  database?.close();
  await rm(folder, { recursive: true, force: true });
});

describe("intégration TMDB et SQLite", () => {
  it("fusionne identifiants et variantes de titre avec un film importé, sans écraser ses données", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [{
      movie: { canonicalId: "arrival", displayTitle: "Arrival", year: 2016, metadata: { custom: "préservé" } },
      evaluations: [{ kind: "historical_range", min: "8,5", max: "9", source: "notes", sourceId: "arrival" }],
    }] });
    expect(await cacheFilm(db, remote)).toBe(true);
    expect(await cacheFilm(db, remote)).toBe(true);
    const { movies, catalogue, signals } = await readCatalogue(db);
    expect(movies).toHaveLength(1);
    expect(movies[0]).toMatchObject({ tmdbId: 329865, metadata: { custom: "préservé", tmdb: { source: "TMDB", fetchedAt: now.toISOString() } } });
    expect(catalogue[0]).toMatchObject({ status: "seen", metadata: { minutes: 116 } });
    expect(signals[0].ratings).toEqual([{ numeric: 8.75 }]);
  });

  it("omet les correspondances de titre ambiguës sans créer de doublon", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "arrival-inconnu", displayTitle: "Arrival" }, status: "seen" },
    ] });
    expect(await cacheFilm(db, remote)).toBe(false);
    expect((await readCatalogue(db)).movies).toHaveLength(1);
  });

  it("rapproche un titre alternatif et un décalage documenté sans changer l’année du profil", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "alt", displayTitle: "L’Arrivée", year: 2015, aliases: ["Arrival"] }, status: "seen" },
    ] });
    expect(await cacheFilm(db, remote)).toBe(false);
    expect((await readCatalogue(db)).movies).toHaveLength(1);
    const verified = { ...remote, releaseYears: [2015, 2016] };
    expect(await cacheFilm(db, verified)).toBe(true);
    expect(await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "edition", displayTitle: "Premier Contact", year: 2016 } },
    ] })).toMatchObject({ updated: 1, created: 0 });
    expect(await cacheFilm(db, { ...remote, tmdbId: 999, imdbId: undefined })).toBe(false);
    const { movies, catalogue } = await readCatalogue(db);
    expect(movies).toHaveLength(1);
    expect(movies[0]).toMatchObject({ displayTitle: "L’Arrivée", year: 2015, tmdbId: remote.tmdbId });
    expect(catalogue[0].status).toBe("seen");
  });

  it("refuse de fusionner en présence de deux titres locaux plausibles et accepte les remakes éloignés", async () => {
    const { db } = database;
    const entries = [
      { movie: { canonicalId: "festival", displayTitle: "Arrival", year: 2015 } },
      { movie: { canonicalId: "salle", displayTitle: "Premier Contact", year: 2016 } },
    ];
    await importProfile(db, { version: 1, entries });
    expect(await cacheFilm(db, { ...remote, releaseYears: [2015, 2016] })).toBe(false);
    expect((await readCatalogue(db)).movies.map(({ tmdbId }) => tmdbId)).toEqual([null, null]);
    expect(await cacheFilm(db, { ...remote, year: 1996, releaseYears: [1996] })).toBe(true);
    expect((await readCatalogue(db)).movies).toHaveLength(3);
  });

  it("valide un titre alternatif avec les années de projection et refuse deux résultats plausibles", async () => {
    const listing = [{ id: remote.tmdbId, title: "Premier Contact", release_date: "2016-11-10" }];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("search/movie")) return mockResponse({ results: listing });
      return mockResponse({
        ...listing[0], alternative_titles: { titles: [{ title: "L’Arrivée" }] },
        release_dates: { results: [{ release_dates: [
          { type: 1, release_date: "2015-12-31T00:00:00Z" },
          { type: 4, release_date: "2017-01-01T00:00:00Z" },
        ] }] },
      });
    });
    const client = new TmdbClient("test-token", fetcher, () => now);
    expect(await client.matchProfileFilm(["L’Arrivée"], 2015, () => false)).toMatchObject({
      tmdbId: remote.tmdbId, releaseYears: [2015, 2016],
    });
    listing[0].title = "L’Arrivée";
    listing.push({ id: 12345, title: "L’Arrivée", release_date: "2015-06-01" });
    expect(await client.matchProfileFilm(["L’Arrivée"], 2015, () => false)).toBeUndefined();
  });

  it("reprend après réouverture, conserve les échecs réseau en attente et n’attend pas le réseau pour classer le cache", async () => {
    await importProfile(database.db, { version: 1, entries: [
      { movie: { canonicalId: "arrival", displayTitle: "Arrival", year: 2016, tmdbId: remote.tmdbId, metadata: { genres: ["Thriller"] } }, status: "unseen" },
      { movie: { canonicalId: "cure", displayTitle: "Cure", year: 1997 }, status: "unseen" },
    ] });
    let releaseFetch: (response: Response) => void = () => undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise((resolveResponse) => { releaseFetch = resolveResponse; }))
      .mockRejectedValueOnce(Error("offline")).mockResolvedValue(mockResponse({ results: [] }));
    const client = new TmdbClient("test-token", fetcher, () => now);
    const step = () => enrichNext(database.db, async () => client, () => false, (write) => write());
    const first = step();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(await findTonight(database.db, criteria, async () => undefined, now)).toMatchObject({ status: "ready" });
    releaseFetch(mockResponse({ id: remote.tmdbId, title: "Arrival", release_date: "2016-11-10" }));
    expect(await first).toBe("working");
    expect(await enrichmentQueue(database.db)).toMatchObject({ total: 2, enriched: 1, skipped: 0, pending: [expect.anything()] });
    database.close();
    database = await openDatabase(join(folder, "cinema.sqlite"), resolve("drizzle"));
    expect(await step()).toBe("offline");
    expect(await enrichmentQueue(database.db)).toMatchObject({ enriched: 1, skipped: 0, pending: [expect.anything()] });
    expect(await step()).toBe("working");
    expect(await step()).toBe("complete");
    expect(await enrichmentQueue(database.db)).toMatchObject({ enriched: 1, skipped: 1, pending: [] });
    await importProfile(database.db, { version: 1, entries: [
      { movie: { canonicalId: "cure", displayTitle: "Cure", year: 1997, aliases: ["キュア"] } },
    ] });
    expect((await enrichmentQueue(database.db)).pending).toHaveLength(1);
    expect(await enrichNext(database.db, async () => client, () => true, (write) => write())).toBe("waiting");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("cumule l’exposition SQLite et respecte les intentions et séances actives", async () => {
    const { db } = database;
    await cacheFilm(db, remote);
    const { films: [film] } = await findTonight(db, criteria, async () => undefined, now);
    const capture = await db.select().from(moodSessions).get();
    await findTonight(db, criteria, async () => undefined, now, true);
    const context = () => readSelectionExposure(db);
    expect((await context()).counts.get(film.id)).toBe(2);
    expect((await readSelectionExposure(db, capture!.id)).counts.size).toBe(0);
    await saveFeedback(db, { action: "intention", movieId: film.id, intention: "watch_later" });
    expect((await context()).saved.has(film.id)).toBe(true);
    await saveFeedback(db, { action: "intention", movieId: film.id, intention: "tonight" });
    expect((await context()).saved.has(film.id)).toBe(true);
    await saveFeedback(db, { action: "intention", movieId: film.id, intention: "not_interested" });
    expect((await context()).saved.has(film.id)).toBe(false);
    expect((await findTonight(db, criteria, async () => undefined, now, true)).films).toHaveLength(0);
    await saveFeedback(db, { action: "launch", movieId: film.id });
    expect((await context()).saved.has(film.id)).toBe(true);
  });

  it("préserve le cache hors ligne, enregistre critères et version, évite les répétitions", async () => {
    const { db } = database;
    await cacheFilm(db, remote);
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("network"));
    const client = new TmdbClient("test-token", fetcher, () => now);
    const result = await findTonight(db, criteria, async () => client, now);
    expect(result).toMatchObject({ status: "ready", connection: "offline", personalized: false, films: [{ title: "Premier Contact" }] });
    expect(await db.select().from(moodSessions).get()).toMatchObject({ criteria: { atmosphere: "tension" } });
    expect(await db.select().from(recommendationHistory).get()).toMatchObject({ rank: 1, engineVersion });
    expect(await findTonight(db, criteria, async () => undefined, now)).toMatchObject({ connection: "unconfigured", status: "exhausted" });
    expect(await findTonight(db, criteria, async () => undefined, now, true)).toMatchObject({ status: "ready" });
  });

  it("persiste l’option Horreur et la désactivation conserve le catalogue, l’historique et les exclusions", async () => {
    const input = { ...criteria, mood: "surprise" as const, selectionCategory: "horror" as const };
    const client = new TmdbClient("test-token", vi.fn<typeof fetch>(), () => now);
    const baseline = vi.spyOn(client, "discover").mockResolvedValue([]);
    const profile = vi.spyOn(client, "discoverPage").mockResolvedValue([remote.tmdbId]);
    vi.spyOn(client, "film").mockResolvedValue({ ...remote, metadata: { ...remote.metadata, genres: ["Horreur"] } });
    const capture = vi.fn<NonNullable<Parameters<typeof findTonight>[6]>>().mockResolvedValue(undefined);
    const find = async (category?: SelectionCategory, allowRecent = false) => findTonight(database.db,
      { ...input, selectionCategory: category }, async () => client, now, allowRecent, undefined, capture, await readHorrorAcquisition(folder));

    expect(await readHorrorAcquisition(folder)).toBe(false);
    await find("horror");
    expect(baseline).toHaveBeenCalledOnce();
    expect(profile).not.toHaveBeenCalled();
    expect(capture.mock.lastCall?.[0].acquisition.pool?.strategy).toBe("baseline");

    await saveHorrorAcquisition(folder, true);
    database.close();
    database = await openDatabase(join(folder, "cinema.sqlite"), resolve("drizzle"));
    expect(await readHorrorAcquisition(folder)).toBe(true);
    for (const category of [...Object.keys(selectionCategories) as SelectionCategory[], undefined]) {
      if (category === "horror") continue;
      await find(category);
      expect(capture.mock.lastCall?.[0].acquisition.pool?.strategy).toBe("baseline");
    }
    expect(profile).not.toHaveBeenCalled();
    const result = await find("horror");
    expect(result.films).toHaveLength(1);
    expect(capture.mock.lastCall?.[0].acquisition.pool).toMatchObject({
      strategy: "profile", detailRequests: 1, after: { afterRotation: 1, beforeRotation: 1 },
    });
    expect(capture.mock.lastCall?.[0].acquisition.pool?.discoveryRequests).toBe(profile.mock.calls.length);
    const id = result.films[0].id;
    const { db } = database;
    const oldHistory = await db.select().from(recommendationHistory).all();
    const state = await readCatalogue(db);
    const expected = recommend(state.catalogue, state.signals, input, new Set(), { referenceDate: "2026-07-13" },
      tonightAffinityModel, tonightRanking, undefined, 10);
    expect(result.films).toEqual(expected.films);

    await saveHorrorAcquisition(folder, false);
    profile.mockClear();
    expect(await find("horror")).toMatchObject({ status: "exhausted", films: [] });
    expect((await find("horror", true)).films).toEqual(result.films);
    expect(capture.mock.lastCall?.[0].acquisition.pool?.strategy).toBe("baseline");
    expect(profile).not.toHaveBeenCalled();
    await saveFeedback(db, { action: "intention", movieId: id, intention: "not_interested" });
    expect((await find("horror", true)).films).toEqual([]);
    expect(await readCatalogue(db)).toMatchObject({ catalogue: [{ id, dismissed: true }] });
    expect(await db.select().from(recommendationHistory).all()).toEqual(expect.arrayContaining(oldHistory));
    expect(await readHorrorAcquisition(folder)).toBe(false);
  });

  it("applique la même exclusion éditoriale Horreur avec baseline et profile", async () => {
    const input = { ...criteria, mood: "surprise" as const, selectionCategory: "horror" as const };
    const client = new TmdbClient("test-token", vi.fn<typeof fetch>(), () => now);
    const ids = [13151, 310131, 15999];
    const baseline = vi.spyOn(client, "discover").mockResolvedValue(ids);
    const profile = vi.spyOn(client, "discoverPage").mockResolvedValue(ids);
    vi.spyOn(client, "film").mockImplementation(async (tmdbId) => ({
      ...remote, tmdbId, title: "Film " + tmdbId, imdbId: undefined, aliases: [], originalTitle: undefined,
      metadata: { ...remote.metadata, genres: tmdbId === 13151 ? ["Horreur", "Familial", "Animation"]
        : tmdbId === 15999 ? ["Horreur", "Animation"] : ["Horreur"],
        keywords: tmdbId === 13151 ? ["cartoon"] : tmdbId === 15999 ? ["adult animation"] : [] },
    }));
    const before = await findTonight(database.db, input, async () => client, now, true);
    const after = await findTonight(database.db, input, async () => client, now, true, undefined, undefined, true);
    expect(baseline).toHaveBeenCalledOnce();
    expect(profile).toHaveBeenCalled();
    expect(before.films.map(({ title }) => title).sort()).toEqual(["Film 15999", "Film 310131"]);
    expect(after.films).toEqual(before.films);
    expect((await readCatalogue(database.db)).movies.map(({ tmdbId }) => tmdbId)).toEqual(ids);
  });

  it("indique profile dans le diagnostic lors du repli hors ligne pour Horreur", async () => {
    const { db } = database;
    await cacheFilm(db, { ...remote, metadata: { ...remote.metadata, genres: ["Horreur"] } });
    const input = { ...criteria, mood: "surprise" as const, selectionCategory: "horror" as const };
    const capture = vi.fn<NonNullable<Parameters<typeof findTonight>[6]>>().mockResolvedValue(undefined);
    const client = new TmdbClient("test-token", vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")), () => now);
    const result = await findTonight(db, input, async () => client, now, false, undefined, capture, true);
    expect(result).toMatchObject({ connection: "offline", films: [{ title: remote.title }] });
    expect(capture.mock.lastCall?.[0].acquisition.pool).toMatchObject({
      strategy: "profile", stop: "tmdb-unavailable", detailRequests: 0, discoveryRequests: 1, after: { afterRotation: 1 },
    });
  });

  it("écarte durablement les refus et n’apprend rien d’un visionnage sans note", async () => {
    const { db } = database;
    await cacheFilm(db, remote);
    const [{ id }] = (await readCatalogue(db)).catalogue;
    expect((await findTonight(db, criteria, async () => undefined, now, true)).films.map((film) => film.id)).toEqual([id]);
    expect(await saveFeedback(db, { action: "intention", movieId: id, intention: "not_interested" })).toMatchObject({ ok: true });
    database.close();
    database = await openDatabase(join(folder, "cinema.sqlite"), resolve("drizzle"));
    const reopened = database.db;
    expect((await findTonight(reopened, criteria, async () => undefined, now, true)).films).toEqual([]);
    expect(await saveFeedback(reopened, { action: "seen", movieId: id, score: null, appreciation: "Un commentaire libre." }))
      .toMatchObject({ ok: true });
    expect(await readCatalogue(reopened)).toMatchObject({ catalogue: [{ id, status: "seen" }], signals: [] });
    expect((await findTonight(reopened, criteria, async () => undefined, now, true)).films).toEqual([]);
  });

  it("programme dix films, protège trois sélections récentes et conserve les exclusions au déblocage", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: Array.from({ length: 33 }, (_, index) => ({
      movie: { canonicalId: `rotation:${index}`, displayTitle: `Rotation ${index}`, year: 2001 + index % 20,
        ...(index === 2 ? { tmdbId: 940721 } : {}),
        metadata: { minutes: 100 + index, reputation: { source: "TMDB", average: 8.5, count: 900 } } },
      status: index === 0 ? "seen" : "unseen",
    })) });
    const { catalogue, signals, movies } = await readCatalogue(db);
    const refused = movies.find(({ displayTitle }) => displayTitle === "Rotation 1")!.id;
    await saveFeedback(db, { action: "intention", movieId: refused, intention: "not_interested" });
    await setFranchisePreference(db, null, "godzilla", true);
    const blocked = new Set([movies.find(({ displayTitle }) => displayTitle === "Rotation 2")!.id]);
    const previous = recommend(catalogue.map((film) => ({ ...film, dismissed: film.id === refused })),
      signals, criteria, new Set(), { referenceDate: "2026-07-13", excludedIds: blocked }, tonightAffinityModel, tonightRanking);
    const session = () => findTonight(db, criteria, async () => undefined, now);
    const first = await session();
    expect(first.films.slice(0, 5)).toEqual(previous.films);
    const rounds = [first, await session(), await session()];
    for (const result of rounds) {
      expect(result.films).toHaveLength(10);
      expect(recommendationSchema.safeParse(result).success).toBe(true);
    }
    expect(new Set(rounds.flatMap(({ films }) => films.map(({ id }) => id))).size).toBe(30);
    expect(await session()).toMatchObject({ status: "exhausted", films: [] });
    expect(await findTonight(db, criteria, async () => undefined, now, true)).toEqual(first);
    const small = await findTonight(db, { ...criteria, maxMinutes: 106 }, async () => undefined, now, true);
    expect(small.films).toHaveLength(4);
    expect(small.films.every(({ title }) => !["Rotation 0", "Rotation 1", "Rotation 2"].includes(title))).toBe(true);
  });

  it("explore le catalogue local, enregistre les films affichés et annonce le repli sans revoir les récents", async () => {
    const { db } = database;
    const metadata = { genres: ["Thriller"], synopsis: "Une enquête entraîne le protagoniste hors de sa ville.",
      minutes: 105, countries: ["FR"], language: "fr", reputation: { source: "TMDB" as const, average: 8.5, count: 900 } };
    await importProfile(db, { version: 1, entries: Array.from({ length: 69 }, (_, index) => ({
      movie: { canonicalId: `explore:${index}`, displayTitle: `Exploration ${index}`, year: index === 8 ? 1960 : 1990 + index % 30,
        ...(index === 2 ? { tmdbId: 940721 } : {}),
        metadata: { ...metadata, directors: [`Réalisation ${index % 10}`], keywords: [`thème ${index % 10}`],
          ...(index === 3 ? { synopsis: "" } : {}), ...(index === 4 ? { minutes: 20 } : {}),
          ...(index === 5 ? { countries: ["US"] } : {}), ...(index === 6 ? { language: "en" } : {}),
          ...(index === 7 ? { minutes: 130 } : {}), ...(index === 9 || index === 10 ? { minutes: 100 } : {}) } },
      status: index === 0 ? "seen" : "unseen",
    })) });
    await importProfile(db, { version: 1, entries: Array.from({ length: 30 }, (_, index) => ({
      movie: { canonicalId: `reference:${index}`, displayTitle: `Référence ${index}`, year: 2010,
        metadata: { ...metadata, directors: [`Réalisation ${index % 10}`], keywords: [`thème ${index % 10}`] } },
      evaluations: [{ kind: "historical_score", score: "10", source: "notes", sourceId: `ref-${index}` }],
    })) });
    const { movies } = await readCatalogue(db);
    const refused = movies.find(({ displayTitle }) => displayTitle === "Exploration 1")!.id;
    await saveFeedback(db, { action: "intention", movieId: refused, intention: "not_interested" });
    await setFranchisePreference(db, null, "godzilla", true);
    const getClient = vi.fn(async () => undefined);
    const filters = { ...criteria, mood: "surprise", selectionCategory: "exploration", requiredCountries: ["FR"],
      requiredLanguages: ["fr"], maxMinutes: 110 } as const;
    const parsed = criteriaSchema.parse(filters);
    const run = () => findTonight(db, parsed, getClient, now);
    const offered = new Set<number>();
    for (let session = 0; session < 6; session++) {
      const result = await run();
      expect(recommendationSchema.parse(result)).toMatchObject({ connection: "cached", exploration: { previouslyOffered: 0 } });
      expect(result.films).toHaveLength(10);
      for (const film of result.films) {
        expect(Number(film.title.split(" ")[1])).toBeGreaterThanOrEqual(9);
        expect(film.reasons[0]).toContain("Jamais proposé");
        expect(film.reasons[0]).toContain("a aussi réalisé");
        expect(offered.has(film.id)).toBe(false);
        offered.add(film.id);
      }
    }
    const exposure = await readSelectionExposure(db);
    expect(exposure.counts).toEqual(new Map([...offered].map((id) => [id, 1])));
    const history = await db.select().from(recommendationHistory);
    expect(history).toHaveLength(60);
    const recent = new Set(history.filter(({ moodSessionId }) => moodSessionId >= 4).map(({ movieId }) => movieId));
    const fallback = await findTonight(db, parsed, getClient, now, true);
    expect(fallback.exploration).toEqual({ previouslyOffered: 10 });
    expect(fallback.films.every(({ id, reasons }) => !recent.has(id) && reasons[0].includes("Déjà proposé"))).toBe(true);
    const narrow = { ...parsed, maxMinutes: 100 };
    const partial = await findTonight(db, narrow, getClient, now);
    expect(partial.films.length).toBeLessThan(10);
    expect(await findTonight(db, narrow, getClient, now, true)).toMatchObject({ status: "exhausted", films: [] });
    expect(getClient).not.toHaveBeenCalled();
  });

  it("écarte les films fictifs du profil d’exemple et retrouve une affiche locale sans réseau", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "demo:fictif-b", displayTitle: "La Dernière Lampe (film fictif)" }, status: "unseen" },
    ] });
    expect(await findTonight(db, criteria, async () => undefined, now)).toMatchObject({ status: "empty" });
    await cacheFilm(db, { ...remote, metadata: { ...remote.metadata, poster: "/arrival.jpg" } });
    const result = await findTonight(db, criteria, async () => undefined, now);
    const posterFolder = join(folder, "posters");
    await mkdir(posterFolder);
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    await writeFile(join(posterFolder, "arrival.jpg"), image);
    expect(await recommendationPoster(result, -1, folder)).toBeUndefined();
    expect(await recommendationPoster(result, result.films[0].id, folder)).toBe("data:image/jpeg;base64," + image.toString("base64"));
  });

  it("découvre des films, obtient des détails normalisés et réutilise les détails frais", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, options) => {
      const url = new URL(String(input));
      expect(url.origin).toBe("https://api.themoviedb.org");
      expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer test-token");
      if (url.pathname.endsWith("/discover/movie")) return mockResponse({ results: [{ id: remote.tmdbId, title: remote.title }] });
      expect(url.pathname).toBe("/3/movie/329865");
      return mockResponse({
        id: remote.tmdbId, title: remote.title, original_title: remote.originalTitle, release_date: "2016-11-10",
        vote_average: 8.1, vote_count: 650, status: "Released", genres: [{ id: 878, name: "Science-Fiction" }],
        keywords: { keywords: [{ id: 123, name: "first contact" }] },
        release_dates: { results: [{ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2016-11-11T00:00:00.000Z" }] }] },
        original_language: "en", production_countries: [{ iso_3166_1: "US" }], runtime: 116,
        overview: "Une linguiste est appelée pour établir le premier contact. Suite du récit.",
        credits: { crew: [{ name: "Denis Villeneuve", job: "Director" }] }, imdb_id: remote.imdbId,
        poster_path: "/arrival.jpg",
      });
    });
    const client = new TmdbClient("test-token", fetcher, () => now);
    expect(await findTonight(database.db, criteria, async () => client, now)).toMatchObject({
      connection: "online", films: [{ metadata: { minutes: 116, directors: ["Denis Villeneuve"],
        synopsis: "Une linguiste est appelée pour établir le premier contact.", poster: "/arrival.jpg",
        reputation: { source: "TMDB", average: 8.1, count: 650 },
        release: { source: "TMDB", primaryDate: "2016-11-10", status: "Released", runtime: 116,
          genres: [{ id: 878, name: "Science-Fiction" }], keywords: [{ id: 123, name: "first contact" }],
          events: [{ country: "US", type: 3, date: "2016-11-11T00:00:00.000Z" }] } } }],
    });
    expect(await findTonight(database.db, criteria, async () => client, now, true)).toMatchObject({ connection: "cached" });
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/movie/329865"))).toHaveLength(1);
  });

  it("capture le vrai vivier après acquisition et les 30 alternatives uniquement sur demande", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: Array.from({ length: 41 }, (_, index) => ({
      movie: { canonicalId: `test:${index}`, displayTitle: `Film ${index}`, year: 1980 + index,
        metadata: { genres: ["Thriller"], reputation: { source: "TMDB", average: 8.2, count: 100 } } },
    })) });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("discover/movie")) return mockResponse({ results: [{ id: 357, title: "Film acquis" }] });
      return mockResponse({ id: 357, title: "Film acquis", release_date: "2025-01-01", runtime: 100,
        vote_average: 9, vote_count: 1500, genres: [{ name: "Thriller" }], keywords: { keywords: [{ name: "sequel" }] },
        belongs_to_collection: { id: 535790, name: "Collection" } });
    });
    const client = new TmdbClient("PRIVATE_TEST_TOKEN", fetcher, () => now);
    const output = join(folder, "capture");
    const capture = vi.fn((report: TonightDiagnostic) => writeTonightDiagnostic(output, report));
    const result = await findTonight(db, criteria, async () => client, now, true, undefined, capture);
    expect(capture).toHaveBeenCalledOnce();
    const report = capture.mock.calls[0][0];
    expect(report.acquisition).toMatchObject({ before: 41, after: 42, discovered: [357],
      lookups: [{ tmdbId: 357, result: "cached" }] });
    expect(report.acquisition.sources).toHaveLength(4);
    expect(result.films[0].franchise).toEqual({ key: "godzilla", name: "Godzilla" });
    expect(result.films.slice(1).every(({ franchise }) => franchise === undefined)).toBe(true);
    expect(report.selected.map(({ id }) => id)).toEqual(result.films.map(({ id }) => id));
    expect(report.selected[0]).toMatchObject({ title: "Film acquis", reputation: { average: 9, count: 1500 },
      review: { metadataKeywords: ["sequel"], franchise: { name: "Godzilla" } }, steps: [{ rank: 1, position: 1 }] });
    expect(report.alternatives).toHaveLength(30);
    expect(report.alternatives.every(({ steps, decision }) => decision.kind === "outranked" && steps.every(({ rank }) => rank > 1))).toBe(true);
    expect(await readFile(join(output, "tonight.md"), "utf8")).toContain("Avis utilisateur");
    const json = await readFile(join(output, "tonight.json"), "utf8");
    expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(report)));
    expect(json).not.toContain("PRIVATE_TEST_TOKEN");
    expect((await stat(join(output, "tonight.json"))).mode & 0o777).toBe(0o600);
    await expect(writeTonightDiagnostic(output, report)).rejects.toMatchObject({ code: "EEXIST" });
    const comparison = await compareTonightAffinity(join(folder, "cinema.sqlite"), JSON.parse(json));
    expect(comparison.variants).toHaveLength(6);
    expect(comparison.variants.at(-1)).toMatchObject({ matchesCapture: true, forbiddenSelections: 0 });
    const legacy = await compareTonightAffinity(join(folder, "cinema.sqlite"), {
      ...report, engineVersion: undefined, size: undefined, recentLimit: undefined, selected: report.selected.slice(0, 5),
    });
    expect(legacy.variants.at(-1)).toMatchObject({ matchesCapture: true, forbiddenSelections: 0 });
    const repeat = await findTonight(db, criteria, async () => client, now, true);
    expect(repeat.films).toEqual(result.films);
    expect(capture).toHaveBeenCalledOnce();
  });

  it("rejoue un diagnostic Cultes pré-calibration et reconnaît le nouveau moteur", async () => {
    await importProfile(database.db, { version: 1, entries: [{
      movie: { canonicalId: "classic:fixture", displayTitle: "Classique de test", year: 1954,
        metadata: { reputation: { source: "TMDB", average: 9, count: 500 } } },
      status: "unseen",
    }] });
    const capture = vi.fn<NonNullable<Parameters<typeof findTonight>[6]>>()
      .mockResolvedValue(undefined);
    const result = await findTonight(database.db, { ...criteria, mood: "surprise", selectionCategory: "classics" }, async () => undefined,
      now, false, undefined, capture);
    expect(result.films.map(({ title }) => title)).toEqual(["Classique de test"]);
    const [report] = capture.mock.calls[0];
    const path = join(folder, "cinema.sqlite");
    const current = await compareTonightAffinity(path, report);
    expect(current.variants.at(-1)).toMatchObject({ matchesCapture: true });
    const old = await compareTonightAffinity(path, { ...report, engineVersion: "1.5.0", selected: [] });
    expect(old.variants.at(-1)).toMatchObject({ matchesCapture: true, selected: [] });
  });

  it("respecte Retry-After sur 429 et distingue une authentification refusée", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": "20" } }));
    const client = new TmdbClient("test-token", fetcher, () => now);
    await expect(client.film(1)).rejects.toMatchObject({ connection: "limited" });
    await expect(client.film(2)).rejects.toMatchObject({ connection: "limited" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const unauthorized = new TmdbClient("test-token", vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 })));
    expect(await findTonight(database.db, criteria, async () => unauthorized, now)).toMatchObject({ connection: "unauthorized", status: "empty" });
  });

  it("plafonne à deux les résultats du flux pré-1970, sans réduire le nombre de candidats modernes", async () => {
    const client = new TmdbClient("test-token", vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const end = url.searchParams.get("primary_release_date.lte");
      const offset = end === "1949-12-31" ? 100 : end === "1979-12-31" ? 200
        : url.searchParams.has("vote_count.lte") ? 300 : 400;
      return mockResponse({ results: Array.from({ length: 20 }, (_, index) => ({ id: offset + index, title: "Film" })) });
    }), () => now);
    const ids = await client.discover(criteria, 0);
    expect(ids.filter((id) => id < 200)).toEqual([100, 101]);
    expect(ids.filter((id) => id >= 200)).toHaveLength(60);
    expect(ids.slice(0, 18).filter((id) => id < 200)).toHaveLength(2);
  });

  it("varie les ères et distingue paramètres d’origine et de langue pour la recherche", () => {
    const queries = discoveryQueries({ ...criteria, requiredCountries: ["ES"], requiredLanguages: ["ja"] }, 4, 2026);
    expect(queries[0]).toMatchObject({ page: "1", with_original_language: "ja", "primary_release_date.gte": "1970-01-01" });
    expect(queries[1]).toMatchObject({ "primary_release_date.gte": "2010-01-01" });
    expect(queries[3]).toMatchObject({ "primary_release_date.gte": "1950-01-01", "primary_release_date.lte": "1959-12-31",
      "vote_count.gte": "35", with_original_language: "ja" });
    expect([0, 4, 8].map((round) => discoveryQueries(criteria, round, 2026)[3]["primary_release_date.gte"]))
      .toEqual(["1900-01-01", "1950-01-01", "1960-01-01"]);
    expect([0, 1, 2, 3, 4, 5].map((round) => discoveryQueries(criteria, round, 2026)[1]["primary_release_date.gte"]))
      .toEqual(["1970-01-01", "1980-01-01", "1990-01-01", "2000-01-01", "2010-01-01", "2020-01-01"]);
    expect(discoveryQueries(criteria, 1, 2026)).toHaveLength(3);
    expect(queries[2]).toMatchObject({ with_origin_country: "ES", with_original_language: "ja" });
  });
});

describe("Exclusions JSON des catégories classiques", () => {
  const profileFile = () => join(folder, "after-dark-editorial-profile-v1.json");

  it("préserve les exclusions SQLite et le score des candidats restants dans les huit catégories", async () => {
    const metadata = {
      genres: ["Comedy", "Thriller", "Drama", "Horror", "Science Fiction"],
      directors: ["Camille Martin"], countries: ["FR"], language: "fr", minutes: 100,
      keywords: ["time travel"], synopsis: "Un rendez-vous manqué change le cours du récit.",
      reputation: { source: "TMDB", average: 9, count: 500 },
    };
    const entries = [
      ["Version locale", ["Alias confirmé"], 2010, ["FR"]],
      ["Film refusé", [], 2010, ["FR"]],
      ["Alias confirmé", [], 2020, ["FR"]],
      ["Homonyme", [], 2010, ["FR"]],
      ["Autre fiche", ["Homonyme"], 2010, ["GB"]],
      ["Pays inconnu", [], 2010, []],
      ["Vu dans SQLite", [], 2010, ["FR"]],
      ["Refus SQLite", [], 2010, ["FR"]],
      ["Titre original traduit", [], 2010, ["FR"]],
      ...Array.from({ length: 10 }, (_, i) => [`Film de test ${i}`, [], 2010, ["FR"]] as const),
    ] as const;
    const { db } = database;
    await importProfile(db, { version: 1, entries: entries.map(([title, aliases, year, countries], i) => ({
      movie: { canonicalId: `pr51:${i}`, tmdbId: 800100 + i, displayTitle: title, aliases: [...aliases], year,
        ...(i === 8 ? { originalTitle: "Titre original confirmé" } : {}),
        metadata: { ...metadata, countries: [...countries], popularity: i === 8 ? 2.5 : i } },
      ...(i === 6 ? { status: "seen" as const, evaluations: [{ kind: "historical_score" as const,
        score: "10", source: "fixture", sourceId: "reference" }] } : {}),
    })) });
    const before = await readCatalogue(db);
    await saveFeedback(db, { action: "intention", movieId: before.movies[7].id, intention: "not_interested" });
    const state = await readCatalogue(db);
    const fetcher = vi.fn<typeof fetch>();
    const getClient = vi.fn(async () => undefined);
    vi.stubGlobal("fetch", fetcher);
    vi.stubEnv("AFTER_DARK_EDITORIAL_DIAGNOSTIC", "0");
    try {
      const run = async (selectionCategory: SelectionCategory, directory?: string) => {
        const capture = vi.fn<(report: TonightDiagnostic) => Promise<void>>(async () => {});
        await findTonight(db, { ...criteria, selectionCategory }, getClient, now, true,
          undefined, capture, false, undefined, undefined, directory);
        return capture.mock.calls[0][0];
      };
      const categories = Object.keys(selectionCategories) as SelectionCategory[];
      const baseline = [];
      for (const category of categories) baseline.push(await run(category));
      await writeFile(profileFile(), JSON.stringify({
        schemaVersion: "1.0.0", editorialTheses: [], tasteNuances: [],
        filmPreferences: { favoritesOrStrongLikes: {}, explicitNumericRatings: [], disappointmentsOrWeakReactions: [] },
        observedRecommendationFeedback: { pr49: {
          dejaVu: ["Alias confirmé (2010)", "Homonyme (2010)", "Pays inconnu (2010, France)", "Titre original confirmé (2010, France)"],
          non: ["Film refusé (2010)"],
        } },
      }));
      for (const [i, category] of categories.entries()) {
        const actual = await run(category, folder);
        expect(actual.pool.overlappingExclusionCounts.profile_exclusion).toBe(3);
        const initial = [...baseline[i].selected, ...baseline[i].alternatives];
        const excluded = [0, 1, 8].map((index) => state.movies[index].id);
        expect(initial.filter(({ id }) => excluded.includes(id))).toHaveLength(3);
        const candidates = [...actual.selected, ...actual.alternatives];
        expect(candidates.map(({ id }) => id).sort()).toEqual(initial.map(({ id }) => id).filter((id) => !excluded.includes(id)).sort());
        for (const { id, score, contributions } of candidates) {
          expect(initial.find((film) => film.id === id)).toMatchObject({ score, contributions });
        }
        expect(actual.pool.overlappingExclusionCounts).toMatchObject({ seen: 1, dismissed: 1 });
      }
      expect(await readCatalogue(db)).toEqual(state);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("retombe sur le résultat habituel si le fichier est absent ou invalide", async () => {
    await cacheFilm(database.db, remote);
    const input = { ...criteria, selectionCategory: "personal" as const };
    const run = (directory?: string) => findTonight(database.db, input, async () => undefined, now, true,
      undefined, undefined, false, undefined, undefined, directory);
    const reference = await run();
    expect(await run(folder)).toEqual(reference);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await writeFile(profileFile(), '{"privé":');
      expect(await run(folder)).toEqual(reference);
      expect(warn).toHaveBeenCalledWith("Profil éditorial local invalide ou illisible. Exclusions JSON ignorées.");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Découverte éditoriale ouverte", () => {
  const filters = criteriaSchema.parse({
    ...criteria, mood: "surprise", selectionCategory: "editorial",
    requiredCountries: ["FR"], requiredLanguages: ["fr"], maxMinutes: 120,
  });
  const genreReason = { referenceId: 1, kind: "genre", trait: "Thriller" };
  const guess = (n: number, director: string | null = "Camille Martin") => ({
    originalTitle: `Chronique ${n}`, year: 2010, director, reason: genreReason,
  });
  const verified = (n: number, patch: Partial<TmdbFilm["metadata"]> = {}): TmdbFilm => ({
    tmdbId: 800_000 + n, title: `Chronique vérifiée ${n}`, originalTitle: `Chronique ${n}`,
    year: 2010, releaseYears: [2010], fetchedAt: now.toISOString(), aliases: [],
    metadata: metadataSchema.parse({
      genres: ["Thriller"], directors: ["Camille Martin"], countries: ["FR"], language: "fr",
      synopsis: "Une enquête relie deux affaires classées.", minutes: 115, ...patch,
    }),
  });
  const run = (client: TmdbClient, provider: EditorialProvider) =>
    findTonight(database.db, filters, async () => client, now, true, undefined, undefined, false, async () => provider);

  const categoryCases = [
    { category: "personal", genres: ["Aventure"], expected: [1, 2] },
    { category: "classics", genres: ["Aventure"], expected: [1] },
    { category: "gems", genres: ["Aventure"], expected: [1] },
    { category: "horror", genres: ["Horreur", "Animation"], expected: [1] },
    { category: "thriller", genres: ["Crime"], expected: [1] },
    { category: "drama", genres: ["Drame"], expected: [1] },
    { category: "comedy", genres: ["Comédie", "Crime"], expected: [1] },
    { category: "scifi", genres: ["Fantastique"], expected: [1] },
  ] as const;

  it.each(categoryCases)("applique le parcours et les critères de $category", async ({ category, genres, expected }) => {
    const { db } = database;
    const credit = { directors: ["Camille Martin"], keywords: ["theatre", "identity", "deception"] };
    if (category === "gems") {
      await importProfile(db, { version: 1, entries: Array.from({ length: 4 }, (_, n) => ({
        movie: { canonicalId: `taste-${n}`, displayTitle: `Référence ${n}`, year: 2000 + n, metadata: credit },
        evaluations: [{ kind: "historical_score" as const, score: "10", source: "test", sourceId: `score-${n}` }],
      })) });
      for (const n of [20, 21, 22]) {
        await cacheFilm(db, verified(n, { popularity: n, directors: ["Autre réalisation"] }));
      }
    }
    const provider = vi.fn<EditorialProvider>(async () => ({
      suggestions: [guess(1), guess(2), guess(3), guess(4)]
        .map((suggestion, n) => category === "classics" ? { ...suggestion, year: [1950, 2010, 2024, 2010][n] } : suggestion)
        .slice(0, category === "gems" || category === "classics" ? 4 : 2),
    }));
    const getProvider = vi.fn(async () => provider);
    const input = criteriaSchema.parse({ ...filters, selectionCategory: category });
    await findTonight(db, input, async () => undefined, now, false, undefined, undefined, false, getProvider);
    expect(getProvider).not.toHaveBeenCalled();

    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title, year) => {
      const n = Number(title.split(" ")[1]);
      const film = verified(n, {
        ...(category === "gems" && n !== 4 ? credit : {}),
        genres: n === 1 ? [...genres] : category === "horror" ? ["Horreur", "Animation", "Familial"] : ["Aventure"],
        ...(category === "thriller" && n === 1 ? { keywords: ["psychological thriller"] } : {}),
        ...(category === "horror" && n === 2 ? { keywords: ["cartoon"] } : {}),
        popularity: n === 3 ? 100 : 2,
        reputation: { source: "TMDB", average: 8.5, count: n === 2 ? 12 : 500 },
      });
      film.year = year;
      film.releaseYears = [year];
      if (category === "classics" && n === 4) film.metadata.reputation = { source: "TMDB", average: 7, count: 500 };
      return { status: "matched", film };
    });
    const result = await findTonight(db, { ...input, discoveryAi: true }, async () => client, now, false, undefined, undefined, false, getProvider);
    expect(result.films.map(({ title }) => title)).toEqual(expected.map((n) => `Chronique vérifiée ${n}`));
    expect(getProvider).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls.every(([, , received]) => received === category)).toBe(true);
    expect(match).toHaveBeenCalledTimes(category === "classics" || category === "gems" ? 4 : 2);
  });

  it("ouvre Comédie à de nouveaux films vérifiés et garde les exclusions avec deux vagues au maximum", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "old-seen", displayTitle: "Titre local", year: 2010 }, status: "seen" },
      { movie: { canonicalId: "old-refused", displayTitle: "À refuser", year: 2010 } },
    ] });
    const original = (await readCatalogue(db)).movies;
    await saveFeedback(db, { action: "intention", movieId: original[1].id, intention: "not_interested" });
    await setFranchisePreference(db, null, "godzilla", true);
    await writeFile(join(folder, "after-dark-editorial-profile-v1.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      editorialTheses: [],
      tasteNuances: [{ statement: "Humour de personnages", evidence: "Deux exemples", status: "provisoire" }],
      filmPreferences: { favoritesOrStrongLikes: {}, explicitNumericRatings: [], disappointmentsOrWeakReactions: [] },
      observedRecommendationFeedback: { pr49: { non: ["Chronique vérifiée 5 (2010)"] } },
    }));

    const { id: legacyId } = await db.insert(moodSessions).values({
      date: now.toISOString(),
      criteria: { atmosphere: "surprise", surpriseMe: true, constraints: [], selectionCategory: "comedy", comedyEditorial: true,
        preferredCountries: [], requiredCountries: ["FR"], preferredLanguages: [], requiredLanguages: ["fr"] },
    }).returning({ id: moodSessions.id }).get();
    const legacy = (await db.select().from(moodSessions)).find(({ id }) => id === legacyId)!.criteria;
    const comedy = criteriaSchema.parse({ ...filters, selectionCategory: legacy.selectionCategory, comedyEditorial: legacy.comedyEditorial });
    expect(comedy).toMatchObject({ selectionCategory: "comedy", discoveryAi: true });
    expect(comedy).not.toHaveProperty("comedyEditorial");
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title, year) => {
      const n = Number(title.split(" ")[1]);
      const film = verified(n, { genres: n === 1 ? ["Thriller"] : ["Comédie", "Crime"], minutes: n === 6 ? 140 : 115 });
      film.year = year;
      film.releaseYears = [year];
      if (n === 2 || n === 3) film.aliases = ["Titre local"];
      if (n === 4) film.aliases = ["À refuser"];
      if (n === 7) film.tmdbId = 800003;
      if (n === 11) film.tmdbId = 940721;
      return { status: "matched", film };
    });

    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "cle-fictive");
    const fetcher = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const { messages, store } = JSON.parse(String(init.body));
      expect(store).toBe(false);
      expect(messages[0].content).toContain("l’humour doit être une composante réelle");
      expect(messages[1].content).not.toContain("Chronique vérifiée 5");
      expect(JSON.parse(messages[1].content)).toMatchObject({
        criteria: { selectionCategory: "comedy", discoveryAi: true },
        editorialProfile: { tasteNuances: [{ statement: "Humour de personnages" }] },
        period: { fromYear: 1980, maxExceptions: 2 },
      });
      const suggestions = fetcher.mock.calls.length === 1
        ? [guess(1), guess(2), { ...guess(3), year: 2020 }, guess(4), guess(5), guess(6), guess(7), guess(11)]
        : [guess(1), ...[8, 9, 10].map((n) => ({ ...guess(n), year: 1960 + n }))];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ suggestions }) } }] });
    });
    vi.stubGlobal("fetch", fetcher);
    const select = () => findTonight(db, comedy, async () => client, now, true,
      undefined, undefined, false, () => localEditorial(folder));
    expect((await select()).films.map(({ title }) => title)).toEqual([
      "Chronique vérifiée 3", "Chronique vérifiée 8", "Chronique vérifiée 9",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(match).toHaveBeenCalledTimes(11);
    expect((await readCatalogue(db)).movies.map(({ tmdbId }) => tmdbId)).toEqual([null, null, 800003, 800008, 800009]);
    const sessions = await db.select().from(moodSessions);
    expect(sessions.find(({ id }) => id === legacyId)?.criteria).toEqual(legacy);
    expect(sessions.find(({ id }) => id !== legacyId)?.criteria).toMatchObject({ selectionCategory: "comedy", discoveryAi: true });
    expect(await db.select().from(recommendationHistory)).toHaveLength(3);
    fetcher.mockClear();
    expect((await select()).films.map(({ title }) => title)).toEqual(["Chronique vérifiée 10"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("découvre par recherche et détails TMDB, et affiche un film absent de SQLite", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [{
      movie: { canonicalId: "taste", displayTitle: "Référence", year: 2012, metadata: { genres: ["Thriller"] } },
      evaluations: [{ kind: "historical_score", score: "9", source: "notes", sourceId: "private-score" }],
    }] });
    const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      expect(input).toBeInstanceOf(URL);
      const url = input as URL;
      if (url.pathname.endsWith("/search/movie")) {
        expect(url.searchParams.get("query")).toBe("Chronique 1");
        expect(url.searchParams.get("primary_release_year")).toBe("2010");
        return Response.json({ results: [{ id: 800001, title: "Chronique vérifiée 1", original_title: "Chronique 1", release_date: "2010-08-10" }] });
      }
      expect(url.pathname).toBe("/3/movie/800001");
      return Response.json({
        id: 800001, title: "Chronique vérifiée 1", original_title: "Chronique 1", release_date: "2010-08-10",
        runtime: 110, original_language: "fr", production_countries: [{ iso_3166_1: "FR" }],
        genres: [{ name: "Thriller" }], credits: { crew: [{ name: "Camille Martin", job: "Director" }] },
        overview: "Une enquête relie deux affaires classées.",
      });
    });
    const provider = vi.fn(async (context: string) => {
      expect(JSON.parse(context)).toMatchObject({ profile: { appreciated: [{ id: 1, title: "Référence" }] } });
      expect(JSON.parse(context)).not.toHaveProperty("candidates");
      expect(context).not.toContain("private-score");
      return { suggestions: [guess(1)] };
    });
    const client = new TmdbClient("test", fetcher);
    expect((await readCatalogue(db)).movies.map(({ tmdbId }) => tmdbId)).toEqual([null]);
    const result = recommendationSchema.parse(await findTonight(db, filters, async () => client, now,
      false, undefined, undefined, false, async () => provider));
    expect(result.films).toHaveLength(1);
    expect(result.films[0]).toMatchObject({
      title: "Chronique vérifiée 1", reasons: [expect.stringContaining("Si tu as aimé Référence")],
    });
    expect((await readCatalogue(db)).movies.map(({ tmdbId }) => tmdbId)).toEqual([null, 800001]);
    expect((await db.select().from(recommendationHistory)).map(({ movieId }) => movieId)).toEqual([result.films[0].id]);
    expect((await db.select().from(moodSessions))[0].criteria.selectionCategory).toBe("editorial");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("charge le profil personnel, transmet les nuances et applique seulement les exclusions identifiées", async () => {
    await writeFile(join(folder, "after-dark-editorial-profile-v1.json"), JSON.stringify({
      schemaVersion: "1.0.0",
      profileId: "identifiant-prive",
      editorialTheses: [{ label: "Ironie", confidence: "prudente", examples: ["Exemple"], avoidOvergeneralization: "Selon le ton" }],
      tasteNuances: [{ statement: "Aime le mélange des tons", evidence: "Deux exemples", status: "provisoire" }],
      filmPreferences: {
        favoritesOrStrongLikes: { cult: ["Référence"] },
        explicitNumericRatings: [{ title: "Référence", ratingRange: [7.5, 9] }],
        disappointmentsOrWeakReactions: [{ title: "Chronique 5", reaction: "mitigée", qualification: "Le rythme seulement" }, { title: "Autre film", reaction: "mitigée" }],
      },
      observedRecommendationFeedback: { pr49: {
        dejaVu: ["Titre alternatif (2010)"], non: ["Titre refusé (2010, France)", "Titre sans année"],
        envie: ["Chronique 4 (2010)"],
      } },
    }));
    vi.stubEnv("AFTER_DARK_OPENAI_API_KEY", "cle-fictive");
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const { messages } = JSON.parse(String(init.body));
      expect(JSON.parse(messages[1].content)).toMatchObject({
        profile: { appreciated: [] },
        editorialProfile: {
          tasteNuances: [{ statement: "Aime le mélange des tons" }],
          filmPreferences: { explicitNumericRatings: [{ ratingRange: [7.5, 9] }],
            disappointmentsOrWeakReactions: [{ qualification: "Le rythme seulement" }, { reaction: "mitigée" }] },
        },
      });
      expect(messages[1].content).not.toContain("Titre refusé");
      expect(messages[1].content).not.toContain("identifiant-prive");
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        suggestions: [1, 2, 3, 4, 5, 6].map((n) => guess(n)),
      }) } }] });
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const client = new TmdbClient("test");
      vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title) => {
        const n = Number(title.split(" ")[1]);
        const film = verified(n);
        film.aliases = [["Titre alternatif"], ["Titre alternatif"], ["Titre refusé"], [], [], ["Titre sans année"]][n - 1];
        if (n === 2) { film.year = 2021; film.releaseYears = [2021]; }
        return { status: "matched", film };
      });
      const profile = await localEditorial(folder);
      const result = await run(client, profile);
      expect(result.films.map(({ title }) => title)).toEqual([2, 4, 5, 6].map((n) => verified(n).title));
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect((await readCatalogue(database.db)).catalogue.every(({ status, dismissed }) => status === "unknown" && !dismissed)).toBe(true);

      await writeFile(join(folder, "after-dark-editorial-profile-v1.json"), '{"schemaVersion":"2.0.0"}');
      await expect(localEditorial(folder)).rejects.toThrow("profil éditorial local");
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("refuse une identité ambiguë et un crédit de réalisation incorrect", async () => {
    const match = (id: number) => ({ id, title: "Chronique 1", release_date: "2010-01-01" });
    const ambiguous = vi.fn(async () => Response.json({ results: [match(800001), match(800002)] }));
    expect(await new TmdbClient("test", ambiguous).matchEditorialFilm("Chronique 1", 2010, null, () => false))
      .toEqual({ status: "ambiguous" });
    expect(ambiguous).toHaveBeenCalledTimes(1);
    const wrongDirector = vi.fn(async (input: Parameters<typeof fetch>[0]) => (input as URL).pathname.endsWith("/search/movie")
      ? Response.json({ results: [match(800001)] })
      : Response.json({ ...match(800001), credits: { crew: [{ name: "Autre personne", job: "Director" }] } }));
    expect(await new TmdbClient("test", wrongDirector).matchEditorialFilm("Chronique 1", 2010, "Camille Martin", () => false))
      .toEqual({ status: "unmatched" });
    expect(wrongDirector).toHaveBeenCalledTimes(2);
  });

  it("vérifie un titre alternatif attesté par les détails sans accepter un résultat approximatif", async () => {
    const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const row = { id: 800001, title: "Chronique", original_title: "Chronique", release_date: "2010-01-01" };
      return (input as URL).pathname.endsWith("/search/movie")
        ? Response.json({ results: [row] })
        : Response.json({ ...row, alternative_titles: { titles: [{ title: "Titre alternatif" }] } });
    });
    const client = new TmdbClient("test", fetcher);
    expect(await client.matchEditorialFilm("Titre alternatif", 2010, null, () => false)).toMatchObject({ status: "matched" });
    expect(await client.matchEditorialFilm("Titre approximatif", 2010, null, () => false)).toEqual({ status: "unmatched" });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(await client.matchEditorialFilm("Titre alternatif", 2010, null, () => false, new Set([800001])))
      .toEqual({ status: "duplicate" });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(await client.matchEditorialFilm("Titre alternatif", 2010, null, () => fetcher.mock.calls.length >= 6))
      .toEqual({ status: "budget" });
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it("respecte les exclusions après rapprochement des alias et ne conserve que les films présentés", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [1, 2, 3].map((n) => ({
      movie: { canonicalId: `local-${n}`, displayTitle: `Ancien titre ${n}`, year: 2010 },
      status: n === 1 ? "seen" : "unseen",
    })) });
    const { movies } = await readCatalogue(db);
    await saveFeedback(db, { action: "intention", movieId: movies[1].id, intention: "not_interested" });
    await setFranchisePreference(db, null, "godzilla", true);
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title) => {
      const n = Number(title.split(" ")[1]);
      const film = verified(n, { minutes: n === 4 ? 140 : 115, language: n === 5 ? "en" : "fr", countries: n === 6 ? ["US"] : ["FR"] });
      if (n <= 3) film.aliases = [`Ancien titre ${n}`];
      if (n === 7) film.tmdbId = 940721;
      return { status: "matched", film };
    });
    expect((await run(client, async () => ({ suggestions: [guess(3)] }))).films).toHaveLength(1);
    match.mockClear();
    const provider = vi.fn(async () => ({ suggestions: [
      { invalid: true }, ...Array.from({ length: 9 }, (_, i) => guess(i + 1)), guess(8),
    ] }));
    const result = await run(client, provider);
    expect(result.films.map(({ title }) => title)).toEqual(["Chronique vérifiée 8", "Chronique vérifiée 9"]);
    expect(result.films[0].reasons[0]).toContain("reste à confirmer");
    expect(provider).toHaveBeenCalledTimes(2);
    expect(match).toHaveBeenCalledTimes(9);
    expect((await readCatalogue(db)).movies.map(({ tmdbId }) => tmdbId)).toEqual([null, null, 800003, 800008, 800009]);
    expect(await db.select().from(recommendationHistory)).toHaveLength(3);
  });

  it("écarte une fiche TMDB distincte si un alias attesté et l’année identifient un film vu, sans écarter un remake", async () => {
    const { db } = database;
    await importProfile(db, { version: 1, entries: [
      { movie: { canonicalId: "seen-alias", tmdbId: 700001, displayTitle: "Titre local", year: 2010 }, status: "seen" },
      { movie: { canonicalId: "tmdb:800001", tmdbId: 800001, displayTitle: "Chronique 1", year: 2010 } },
    ] });
    const client = new TmdbClient("test");
    vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title) => {
      const number = Number(title.split(" ")[1]);
      const film = verified(number);
      film.aliases = ["Titre local"];
      if (number === 2) { film.year = 2020; film.releaseYears = [2020]; }
      return { status: "matched", film };
    });
    const result = await run(client, async () => ({ suggestions: [guess(1), { ...guess(2), year: 2020 }] }));
    expect(result.films.map(({ title }) => title)).toEqual(["Chronique vérifiée 2"]);
    expect((await readCatalogue(db)).catalogue.map(({ status }) => status)).toEqual(["seen", "unknown", "unknown"]);
  });

  it("complète avec une seule vague et ignore les titres déjà traités", async () => {
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title) => ({
      status: "matched", film: verified(Number(title.split(" ")[1])),
    }));
    const provider = vi.fn()
      .mockResolvedValueOnce({ suggestions: [guess(1), guess(2)] })
      .mockResolvedValueOnce({ suggestions: [guess(1), ...Array.from({ length: 12 }, (_, i) => guess(i + 3))] });
    expect((await run(client, provider)).films).toHaveLength(10);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(JSON.parse(provider.mock.calls[1][0]).alreadyProposed).toEqual([
      { originalTitle: "Chronique 1", year: 2010 }, { originalTitle: "Chronique 2", year: 2010 },
    ]);
    expect(match.mock.calls.filter(([title]) => title === "Chronique 1")).toHaveLength(1);
    expect(await database.db.select().from(moodSessions)).toHaveLength(1);
  });

  it("conserve la liste partielle et compte les candidats non vérifiés après épuisement du budget", async () => {
    const client = new TmdbClient("test");
    const date = vi.spyOn(Date, "now").mockReturnValue(0);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubEnv("AFTER_DARK_EDITORIAL_DIAGNOSTIC", "1");
    try {
      const match = vi.spyOn(client, "matchEditorialFilm").mockImplementationOnce(async () => {
        date.mockReturnValue(30_000);
        return { status: "matched", film: verified(1) };
      });
      const provider = vi.fn(async () => ({ suggestions: [guess(1), guess(2), guess(3)] }));
      expect((await run(client, provider)).films).toHaveLength(1);
      expect(match).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(JSON.parse(info.mock.calls.at(-1)![1])).toMatchObject({
        received: 3, matched: 1, accepted: 1, failures: { budget: 2 },
      });
    } finally {
      vi.unstubAllEnvs();
      date.mockRestore();
      info.mockRestore();
    }
  });

  it("borne les vérifications à 25 propositions et la persistance à dix films", async () => {
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm").mockImplementation(async (title) => ({
      status: "matched", film: verified(Number(title.split(" ")[1])),
    }));
    const result = await run(client, async () => ({
      suggestions: Array.from({ length: 30 }, (_, i) => guess(i + 1)),
    }));
    expect(match).toHaveBeenCalledTimes(25);
    expect(result.films).toHaveLength(10);
    expect((await readCatalogue(database.db)).movies).toHaveLength(10);
  });

  it("arrête les appels TMDB en cas de limite de débit et conserve les films déjà vérifiés", async () => {
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm")
      .mockResolvedValueOnce({ status: "matched", film: verified(1) })
      .mockRejectedValueOnce(new TmdbError("limited"));
    const result = await run(client, async () => ({ suggestions: [guess(1), guess(2), guess(3)] }));
    expect(match).toHaveBeenCalledTimes(2);
    expect(result.films.map(({ title }) => title)).toEqual(["Chronique vérifiée 1"]);
    expect((await readCatalogue(database.db)).movies).toHaveLength(1);
  });

  it("réessaie un format invalide une fois et signale la liste vide sans lancer TMDB", async () => {
    const client = new TmdbClient("test");
    const match = vi.spyOn(client, "matchEditorialFilm");
    const provider = vi.fn().mockResolvedValueOnce({ suggestions: [{ id: 1 }] }).mockResolvedValueOnce({ suggestions: [] });
    await expect(run(client, provider)).rejects.toThrow("format inattendu, liste vide");
    expect(provider).toHaveBeenCalledTimes(2);
    expect(match).not.toHaveBeenCalled();
    expect(await database.db.select().from(moodSessions)).toEqual([]);
  });

  it("garde les modes historiques indépendants du fournisseur éditorial", async () => {
    const getEditorial = vi.fn();
    for (const selectionCategory of ["personal", "exploration", "comedy"] as const) {
      await findTonight(database.db, { ...filters, selectionCategory }, async () => undefined, now,
        false, undefined, undefined, false, getEditorial);
    }
    expect(getEditorial).not.toHaveBeenCalled();
  });
});
