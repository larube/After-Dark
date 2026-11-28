import { acquisitionProfile } from "../domain/acquisition-profile";
import { signalValue } from "../domain/affinity";
import { normalizeTitle } from "../domain/ratings";
import type { acquisitionPlan } from "../main/acquisition-plan";
import type { readCatalogue } from "../db/recommendations";
import type { TmdbClient, TmdbFilm } from "../main/tmdb";

type Catalogue = Awaited<ReturnType<typeof readCatalogue>>;
type Credit = { id: number; director: string };

export function verifyDirector(film: TmdbFilm | undefined, anchor: { id: number; year: number | null; titles: string[]; director: string }): Credit | undefined {
  if (!film || film.tmdbId !== anchor.id || !anchor.year || ![film.year, ...film.releaseYears].includes(anchor.year)
    || film.metadata.directors.length !== 1 || film.directorIds?.length !== 1) return;
  const aliases = [film.title, film.originalTitle ?? "", ...film.aliases].map(normalizeTitle);
  if (!anchor.titles.some((title) => aliases.includes(normalizeTitle(title)))) return;
  if (normalizeTitle(film.metadata.directors[0]) === anchor.director) return { id: film.directorIds[0], director: anchor.director };
}

export function creditRestoration() {
  const attempted = new Set<number>();
  const verified = new Map<number, Credit>();
  function profile(state: Catalogue) {
    return acquisitionProfile(state.catalogue, state.signals, state.movies.map((movie) => {
      const credit = verified.get(movie.id);
      return credit ? { ...movie, metadata: { ...movie.metadata, tmdb: { directorIds: [credit.id] } } } : movie;
    }));
  }
  async function restore(state: Catalogue, client: TmdbClient, budget: number) {
    const titles = new Map(state.movies.map((movie) => [movie.id, movie]));
    const positive = state.signals.filter((signal) => (signalValue(signal) ?? 0) > 0 && signal.film.metadata.directors.length === 1);
    const counts = new Map<string, number>();
    for (const { film } of positive) {
      const director = normalizeTitle(film.metadata.directors[0]);
      counts.set(director, (counts.get(director) ?? 0) + 1);
    }
    const candidates = positive.flatMap(({ film }) => {
      const movie = titles.get(film.id);
      const director = normalizeTitle(film.metadata.directors[0]);
      if (!movie?.tmdbId || attempted.has(movie.tmdbId) || (counts.get(director) ?? 0) < 2) return [];
      const tmdb = movie.metadata?.tmdb;
      if (tmdb && typeof tmdb === "object" && "directorIds" in tmdb && Array.isArray(tmdb.directorIds) && tmdb.directorIds.length) return [];
      return [{ movie, director }];
    }).sort((a, b) => (counts.get(b.director)! - counts.get(a.director)!) || a.director.localeCompare(b.director) || a.movie.id - b.movie.id);
    let calls = 0;
    for (const { movie, director } of candidates.slice(0, budget)) {
      const id = movie.tmdbId!;
      attempted.add(id);
      calls++;
      const film = await client.film(id);
      const credit = verifyDirector(film, { id, year: movie.year, titles: [movie.displayTitle, movie.originalTitle ?? ""], director });
      if (credit) verified.set(movie.id, credit);
    }
    return calls;
  }
  return { restore, profile, restored: () => verified.size, attempts: () => attempted.size };
}

export function exploratoryPlan(plan: ReturnType<typeof acquisitionPlan>, round: number) {
  const [general, ...otherGeneral] = plan.initial.filter(({ kind }) => kind === "general");
  const targeted = plan.initial.filter(({ kind }) => kind !== "general");
  const second = otherGeneral[0];
  return {
    initial: [...(general ? [general] : []), ...targeted, ...(second ? [{ ...second, parameters: {
      ...second.parameters, page: String(1 + round % 4),
    } }] : []), ...otherGeneral.slice(1)],
    reserve: plan.reserve,
  };
}
