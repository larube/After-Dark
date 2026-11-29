import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CinemaDatabase } from "../db/client";
import { readCatalogue, readHistory, readSelectionExposure, saveRecommendation } from "../db/recommendations";
import { filmFranchise } from "../domain/franchises";
import { franchiseExclusions } from "../db/franchises";
import { selectionPreferences, type TonightPreferences } from "../domain/tonight-preferences";
import { tonightDiagnostic, type TonightDiagnostic } from "../diagnostics/tonight";
import { diagnoseRecommendation, recommend, tonightAffinityModel, tonightRanking } from "../domain/recommendation";
import { recentSelectionLimit, selectionSize, usesEditorialSelection, type Criteria, type Recommendation } from "../shared/recommendation";
import { movieTitles } from "../db/schema";
import { editorialCatalogueExclusions, loadEditorialProfile } from "./editorial-profile";
import { editorialSelection } from "./editorial-selection";
import { EditorialError, type EditorialProvider } from "./editorial-provider";
import { acquireTonight } from "./acquire";
import { TmdbClient, TmdbError } from "./tmdb";

const config = z.strictObject({ tmdbReadToken: z.string().trim().min(1).max(4096) });
const configCache = new Map<string, TmdbClient>();

export async function localTmdb(directory: string) {
  let token = process.env.AFTER_DARK_TMDB_READ_TOKEN?.trim();
  try {
    token ||= config.parse(JSON.parse(await readFile(join(directory, "tmdb.json"), "utf8"))).tmdbReadToken;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new TmdbError("unauthorized");
  }
  let client = configCache.get(token);
  if (!client) {
    configCache.clear();
    client = new TmdbClient(token);
    configCache.set(token, client);
  }
  return client;
}

export async function findTonight(
  db: CinemaDatabase, criteria: Criteria, getClient: () => Promise<TmdbClient | undefined>, now = new Date(), allowRecent = false,
  preferences?: TonightPreferences, onDiagnostic?: (report: TonightDiagnostic) => Promise<void>, profileHorror = false,
  getEditorial?: () => Promise<EditorialProvider>, cancellation?: AbortSignal, editorialProfileDirectory?: string,
): Promise<Recommendation> {
  const selection = { ...selectionPreferences, ...preferences };
  const date = now.toISOString();
  if (usesEditorialSelection(criteria)) {
    if (!getEditorial) throw new EditorialError("Découverte éditoriale non configurée.");
    const { result, movies } = await editorialSelection(db, criteria, now, selection, getEditorial, getClient, cancellation);
    return withFranchises(result, movies);
  }
  const catalogue = await readCatalogue(db);
  const history = await readHistory(db, recentSelectionLimit);
  if (criteria.selectionCategory === "exploration") {
    const excludedIds = await franchiseExclusions(db, catalogue.movies);
    const exposure = await readSelectionExposure(db);
    const result: Recommendation = { ...recommend(catalogue.catalogue, catalogue.signals, criteria, history.recent,
      { referenceDate: date.slice(0, 10), excludedIds }, tonightAffinityModel, tonightRanking, selection, selectionSize,
      { ...exposure, sessionSeed: date.slice(0, 10) + ":" + (history.round + 1) }), connection: "cached" };
    if (result.films.length) await saveRecommendation(db, criteria, result, date);
    return withFranchises(result, catalogue.movies);
  }
  const recent = allowRecent ? new Set<number>() : history.recent;
  const strategy = profileHorror && criteria.selectionCategory === "horror" ? "profile" : "baseline";
  const { state, blocked, report } = await acquireTonight(db, catalogue, criteria, recent, history.round, now, getClient, preferences,
    { strategy, measure: !!onDiagnostic });
  const localProfile = criteria.selectionCategory && editorialProfileDirectory
    ? await loadEditorialProfile(editorialProfileDirectory).catch(() => {
      console.warn("Profil éditorial local invalide ou illisible. Exclusions JSON ignorées.");
      return undefined;
    })
    : undefined;
  let profileExcludedIds: ReadonlySet<number> | undefined;
  if (localProfile?.exclusions.length) {
    const aliases = new Map<number, string[]>();
    for (const { movieId, title } of await db.select().from(movieTitles)) {
      const titles = aliases.get(movieId) ?? [];
      titles.push(title);
      aliases.set(movieId, titles);
    }
    const identities = new Map(state.movies.map((movie) => [movie.id, movie]));
    profileExcludedIds = editorialCatalogueExclusions(localProfile, state.catalogue.map((film) => ({
      ...film, originalTitle: identities.get(film.id)?.originalTitle, aliases: aliases.get(film.id) ?? [],
    })));
  }
  const args = [state.catalogue, state.signals, criteria, recent,
    { referenceDate: date.slice(0, 10), excludedIds: blocked, profileExcludedIds }, tonightAffinityModel, tonightRanking, selection, selectionSize] as const;
  const exposure = allowRecent ? undefined : await readSelectionExposure(db);
  const trace = onDiagnostic ? diagnoseRecommendation(...args, undefined, exposure) : undefined;
  if (criteria.selectionCategory && editorialProfileDirectory && process.env.AFTER_DARK_EDITORIAL_DIAGNOSTIC === "1") {
    console.info("Exclusions du profil éditorial", JSON.stringify({ profile_exclusion: profileExcludedIds?.size ?? 0 }));
  }
  const result = { ...(trace?.result ?? recommend(...args, exposure)), connection: report.connection };
  await saveRecommendation(db, criteria, result, date);
  if (trace && onDiagnostic) {
    try {
      await onDiagnostic(tonightDiagnostic({
        date, criteria, allowRecent, preferences: selection, size: selectionSize, recentLimit: recentSelectionLimit, catalogue: state.catalogue, movies: state.movies, trace,
        acquisition: report,
      }));
    } catch {
      console.error("Impossible d’écrire le diagnostic Ce soir.");
    }
  }
  return withFranchises(result, state.movies);
}

function withFranchises(result: Recommendation, storedMovies: Awaited<ReturnType<typeof readCatalogue>>["movies"]): Recommendation {
  const movies = new Map(storedMovies.map((movie) => [movie.id, movie]));
  return { ...result, films: result.films.map((film) => {
    const movie = movies.get(film.id);
    const franchise = movie && filmFranchise(movie);
    return franchise ? { ...film, franchise: { key: franchise.key, name: franchise.name } } : film;
  }) };
}
