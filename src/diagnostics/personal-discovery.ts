import { performance } from "node:perf_hooks";
import { normalizeTitle } from "../domain/ratings";
import { signalValue } from "../domain/affinity";
import { diagnoseRecommendation, tonightAffinityModel, tonightRanking, type Film } from "../domain/recommendation";
import { selectionPreferences } from "../domain/tonight-preferences";
import { readCatalogue, readHistory, readSelectionExposure, saveRecommendation } from "../db/recommendations";
import { acquisitionProfile } from "../domain/acquisition-profile";
import { openDatabase } from "../db/client";
import { franchiseExclusions } from "../db/franchises";
import { acquireTonight } from "../main/acquire";
import { acquisitionPlan } from "../main/acquisition-plan";
import { TmdbError, type TmdbClient } from "../main/tmdb";
import { recentSelectionLimit, selectionSize, type Criteria, type SelectionCategory } from "../shared/recommendation";
import { withSnapshotFile } from "./cli";
import { creditRestoration, exploratoryPlan } from "./discovery-credits";

export const experimentBudget = { pages: 4, details: 18 } as const;
export const defaultExperimentCategories = ["personal", "gems", "horror"] as const;

const isAdmissible = ({ causes }: ReturnType<typeof diagnoseRecommendation>["exclusions"][number]) =>
  !Object.entries(causes).some(([key, value]) => key !== "periodLimit" && value);

function catalogueFacts(state: Awaited<ReturnType<typeof readCatalogue>>) {
  const movies = new Map(state.movies.map((movie) => [movie.id, movie]));
  const counts = (signals: typeof state.signals) => ({
    count: signals.length,
    withGenres: signals.filter(({ film }) => film.metadata.genres.length).length,
    withKeywords: signals.filter(({ film }) => film.metadata.keywords.length).length,
    withKeywordIds: signals.filter(({ film }) => film.metadata.release?.keywords?.some(({ id }) => id)).length,
    withDirectors: signals.filter(({ film }) => film.metadata.directors.length).length,
    withTmdbId: signals.filter(({ film }) => movies.get(film.id)?.tmdbId).length,
    withDirectorIds: signals.filter(({ film }) => {
      const cache = movies.get(film.id)?.metadata?.tmdb;
      return cache && typeof cache === "object" && "directorIds" in cache && Array.isArray(cache.directorIds) && cache.directorIds.length;
    }).length,
  });
  return {
    catalogue: state.catalogue.length, all: counts(state.signals),
    positive: counts(state.signals.filter((signal) => (signalValue(signal) ?? 0) > 0)),
    negative: counts(state.signals.filter((signal) => (signalValue(signal) ?? 0) < 0)),
    sources: acquisitionProfile(state.catalogue, state.signals, state.movies),
  };
}

function universeLabels(film: Film) {
  const { countries, genres, keywords } = film.metadata;
  const tags = new Set(genres.map(normalizeTitle));
  const hints = new Set(keywords.map(normalizeTitle));
  const genre = (...values: string[]) => values.some((value) => tags.has(value));
  return [
    ...(genre("thriller", "crime") ? ["Thriller / crime"] : []),
    ...(genre("science fiction", "fantasy", "fantastique") ? ["SF / fantastique"] : []),
    ...(countries.includes("ES") ? ["Production espagnole"] : []),
    ...(countries.includes("FR") && genre("comedie", "comedy") ? ["Comédie française"] : []),
    ...(countries.some((code) => ["CN", "HK", "ID", "IN", "JP", "KR", "MY", "PH", "SG", "TH", "TW", "VN"].includes(code)) ? ["Productions asiatiques documentées"] : []),
    ...(Number(film.year) >= 1900 && Number(film.year) < 1980 ? ["Répertoire avant 1980"] : []),
    ...(["psychological thriller", "psychological horror", "surrealism", "body horror"].some((key) => hints.has(key)) ? ["Psychologique / étrange, indices TMDB"] : []),
    ...(["independent film", "avant garde", "experimental film"].some((key) => hints.has(key)) ? ["Indépendant / expérimental, indices TMDB"] : []),
  ];
}

export type DiscoveryExperiment = Awaited<ReturnType<typeof comparePersonalDiscovery>>;
type Arm = "fixed-reference" | "affinity" | "network-reference" | "acquisition";
export async function comparePersonalDiscovery(options: {
  snapshot: string; date: string; criteria: Criteria; categories: readonly SelectionCategory[]; sessions: number;
  client?: () => Promise<TmdbClient | undefined>; profileHorror?: boolean; migrations?: string;
}) {
  const { date, categories, sessions, client } = options;
  if (!Number.isInteger(sessions) || sessions < 1 || sessions > 10) throw Error("Choisissez entre 1 et 10 séances.");
  const now = new Date(date + "T00:00:00Z");
  const replay = (snapshot: string, category: SelectionCategory, arm: Arm) => withSnapshotFile(snapshot, async (file) => {
    const { db, close } = await openDatabase(file, options.migrations ?? "drizzle");
    try {
      const initial = await readCatalogue(db);
      const facts = catalogueFacts(initial);
      const initialIds = new Set(initial.catalogue.map(({ id }) => id));
      const presented = new Set<number>();
      const restoration = creditRestoration();
      const criteria = { ...options.criteria, selectionCategory: category };
      const rounds = [];
      for (let index = 0; index < sessions; index++) {
        const started = performance.now();
        const history = await readHistory(db, recentSelectionLimit);
        const exposure = await readSelectionExposure(db);
        let state = await readCatalogue(db);
        const known = new Set(state.catalogue.map(({ id }) => id));
        let blocked = await franchiseExclusions(db, state.movies);
        let network;
        let creditCalls = 0;
        let creditError: string | undefined;
        if (arm === "network-reference" || arm === "acquisition") {
          const service = await client?.().catch((error: unknown) => {
            if (!(error instanceof TmdbError)) throw error;
            creditError = error.connection;
            return undefined;
          });
          if (arm === "acquisition" && service) {
            const attempted = restoration.attempts();
            try {
              await restoration.restore(state, service, 2);
            } catch (error) {
              if (!(error instanceof TmdbError)) throw error;
              creditError = error.connection;
            }
            creditCalls = restoration.attempts() - attempted;
          }
          const experiment = arm === "acquisition" ? ((cache: typeof state, input: Criteria, round: number, year: number) =>
            exploratoryPlan(acquisitionPlan(input, restoration.profile(cache), round, year), round)) : undefined;
          const strategy = experiment || (category === "horror" && options.profileHorror) ? "profile" : "baseline";
          const acquired = await acquireTonight(db, state, criteria, history.recent, history.round, now,
            async () => creditError ? undefined : service, undefined,
            { strategy, budget: { ...experimentBudget, details: experimentBudget.details - creditCalls }, experiment });
          ({ state, blocked, report: network } = acquired);
        }
        const policy = { referenceDate: date, excludedIds: blocked };
        const run = (model: Parameters<typeof diagnoseRecommendation>[5]) => diagnoseRecommendation(state.catalogue, state.signals,
          criteria, history.recent, policy, model, tonightRanking, selectionPreferences, selectionSize, undefined, exposure);
        const common = run(tonightAffinityModel);
        const trace = arm === "affinity" ? run("specificity") : common;
        const scoreById = new Map(common.base.map((row) => [row.id, row]));
        const variantScores = new Map(trace.base.map((row) => [row.id, row]));
        const tmdb = new Map(state.movies.map(({ id, tmdbId }) => [id, tmdbId]));
        const fresh = state.catalogue.filter(({ id }) => !known.has(id));
        const eligible = new Set(trace.exclusions.filter(isAdmissible).map(({ id }) => id));
        const identity = (id: number) => initialIds.has(id) || !tmdb.get(id) ? `local:${id}` : `tmdb:${tmdb.get(id)}`;
        const films = trace.result.films.map((film) => {
          const { id, title, year, metadata } = film;
          const commonScore = scoreById.get(id)!;
          const actual = variantScores.get(id)!;
          return {
            key: identity(id), title, year, synopsis: metadata.synopsis, poster: metadata.poster, directors: metadata.directors,
            genres: metadata.genres, countries: metadata.countries, universes: universeLabels(film),
            neverOffered: !exposure.counts.has(id), repeated: presented.has(id), acquired: !initialIds.has(id),
            score: commonScore.score, affinity: commonScore.affinity.score, commonRank: commonScore.rank,
            signals: actual.affinity.matches.slice(0, 4).map(({ label, contribution }) => ({ label, contribution })),
            negative: actual.affinity.matches.filter(({ contribution }) => contribution < 0).slice(-2).map(({ label, contribution }) => ({ label, contribution })),
          };
        });
        const filmsById = new Map(state.catalogue.map((film) => [film.id, film]));
        const localByTmdb = new Map(state.movies.map(({ id, tmdbId }) => [tmdbId, id]));
        const sources = network?.sources.map(({ kind, parameters, ids }) => {
          const matched = [...new Set(ids ?? [])].flatMap((id) => localByTmdb.get(id) ?? []);
          return { kind: kind ?? "general", parameters, matched: matched.length,
            alreadyKnown: matched.filter((id) => known.has(id)).length,
            newAdmissible: matched.filter((id) => !known.has(id) && eligible.has(id)).length };
        });
        const promisingUnselected = common.base.filter(({ id }) => !initialIds.has(id) && eligible.has(id)
          && !trace.result.films.some((film) => film.id === id)).slice(0, 5).map(({ id, rank, score }) => ({ title: filmsById.get(id)!.title, rank, score }));
        trace.result.films.forEach(({ id }) => presented.add(id));
        await saveRecommendation(db, criteria, { ...trace.result, connection: network?.connection ?? "unconfigured" }, now.toISOString());
        rounds.push({ films, admissible: eligible.size, newFilms: fresh.length, newAdmissible: fresh.filter(({ id }) => eligible.has(id)).length,
          connection: creditError ?? network?.connection ?? "unconfigured", creditCalls,
          pages: network?.pool?.discoveryRequests ?? 0, details: (network?.pool?.detailRequests ?? 0) + creditCalls,
          milliseconds: Math.round(performance.now() - started), sources, promisingUnselected });
      }
      return { category, arm, facts, creditsRestored: restoration.restored(), restoredDirectorSources: restoration.profile(await readCatalogue(db)).directors.length, rounds };
    } finally {
      close();
    }
  });
  return withSnapshotFile(options.snapshot, async (frozen) => {
    const results = [];
    for (const [index, category] of categories.entries()) {
      const arms: Arm[] = ["fixed-reference", "affinity", "network-reference", "acquisition"];
      if (index % 2) arms.reverse();
      for (const arm of arms) {
        // Keep a complete offline comparison. A simulated client also uses these two network arms.
        if (!client && (arm === "network-reference" || arm === "acquisition")) continue;
        results.push(await replay(frozen, category, arm));
      }
    }
    return { format: "personal-discovery-v1", date, sessions, budget: experimentBudget, results } as const;
  });
}
