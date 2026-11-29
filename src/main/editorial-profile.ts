import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CinemaDatabase } from "../db/client";
import type { readCatalogue } from "../db/recommendations";
import { movieTitles } from "../db/schema";
import { normalizeTitle } from "../domain/ratings";
import type { TmdbFilm } from "./tmdb";

const filename = "after-dark-editorial-profile-v1.json";
const maxBytes = 32 * 1024;
const text = z.string().trim().min(1).max(1200);
const rating = z.number().min(0).max(10);
const texts = z.array(text).max(100);
const verdicts = z.object({ dejaVu: texts.optional(), non: texts.optional(), envie: texts.optional(), peutEtre: texts.optional() });
const schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  editorialTheses: z.array(z.object({
    label: text, confidence: text, examples: texts, avoidOvergeneralization: text,
  })).max(30),
  tasteNuances: z.array(z.object({ statement: text, evidence: text, status: text })).max(30),
  filmPreferences: z.object({
    favoritesOrStrongLikes: z.record(z.string(), texts),
    explicitNumericRatings: z.array(z.union([
      z.object({ title: text, rating }),
      z.object({ title: text, ratingRange: z.tuple([rating, rating]) }),
    ])).max(100),
    disappointmentsOrWeakReactions: z.array(z.object({ title: text, reaction: text, qualification: text.optional() })).max(100),
  }),
  observedRecommendationFeedback: z.object({
    manualTest1: verdicts.optional(), manualTest2: verdicts.optional(), initialEditorial: verdicts.optional(),
    openDiscoveryTest2: verdicts.optional(), pr49: verdicts.optional(),
  }),
});

function identity(entry: string) {
  const match = /^(.+)\s+\((\d{4})(?:,\s*([^()]+))?\)$/.exec(entry);
  if (!match) return [];
  const [, title, year, country] = match;
  const names = title.split(/\s+\/\s+/).map(normalizeTitle).filter(Boolean);
  return names.length ? [{ names, year: Number(year), country: country && normalizeTitle(country) }] : [];
}

export async function loadEditorialProfile(directory: string) {
  const file = await open(join(directory, filename)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead > maxBytes) throw new Error("Profil trop volumineux");
    const { editorialTheses, tasteNuances, filmPreferences, observedRecommendationFeedback } =
      schema.parse(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")));
    const sessions = Object.values(observedRecommendationFeedback);
    return {
      taste: { editorialTheses, tasteNuances, filmPreferences, reactionsToSuggestions: sessions.map(({ envie, peutEtre }) => ({ envie, peutEtre })) },
      exclusions: sessions.flatMap(({ dejaVu, non }) => [...(dejaVu ?? []), ...(non ?? [])].flatMap(identity)),
    };
  } finally {
    await file.close();
  }
}

export type LocalEditorialProfile = NonNullable<Awaited<ReturnType<typeof loadEditorialProfile>>>;

const countryNames = new Intl.DisplayNames("fr", { type: "region" });

type FilmIdentity = {
  title: string;
  originalTitle?: string | null;
  aliases: readonly string[];
  year?: number | null;
  metadata: { countries: readonly string[] };
};

function prepareIdentity(film: FilmIdentity) {
  return {
    year: film.year,
    countries: film.metadata.countries,
    names: new Set([film.title, film.originalTitle, ...film.aliases].flatMap((title) => title ? [normalizeTitle(title)] : [])),
  };
}

type VerdictIdentity = LocalEditorialProfile["exclusions"][number];
type PreparedIdentity = ReturnType<typeof prepareIdentity>;

function matchesTitleAndYear({ names, year }: VerdictIdentity, film: PreparedIdentity) {
  return film.year === year && names.some((name) => film.names.has(name));
}

function matchesCountry({ country }: VerdictIdentity, film: PreparedIdentity) {
  return !country || film.countries.some((code) => normalizeTitle(countryNames.of(code) ?? code) === country);
}

export function matchesEditorialExclusion({ exclusions }: LocalEditorialProfile, film: TmdbFilm) {
  const identity = prepareIdentity(film);
  return exclusions.some((verdict) => matchesTitleAndYear(verdict, identity) && matchesCountry(verdict, identity));
}

export function editorialCatalogueExclusions({ exclusions }: LocalEditorialProfile, films: readonly (FilmIdentity & { id: number })[]) {
  const identities = films.map((film) => ({ ...prepareIdentity(film), id: film.id }));
  const excluded = new Set<number>();
  for (const verdict of exclusions) {
    const plausible = identities.filter((film) => matchesTitleAndYear(verdict, film) &&
      (!film.countries.length || matchesCountry(verdict, film)));
    // Missing country cannot confirm a match, but can keep an otherwise matching homonym ambiguous.
    if (plausible.length === 1 && matchesCountry(verdict, plausible[0])) excluded.add(plausible[0].id);
  }
  return excluded;
}

export async function readEditorialCatalogueIdentities(db: CinemaDatabase, state: Awaited<ReturnType<typeof readCatalogue>>) {
  const aliases = new Map<number, string[]>();
  for (const { movieId, title } of await db.select().from(movieTitles)) {
    const titles = aliases.get(movieId) ?? [];
    titles.push(title);
    aliases.set(movieId, titles);
  }
  const originals = new Map(state.movies.map(({ id, originalTitle }) => [id, originalTitle]));
  return state.catalogue.map((film) => ({
    ...film, originalTitle: originals.get(film.id), aliases: aliases.get(film.id) ?? [],
  }));
}

export function resolveEditorialReference<T extends FilmIdentity>(title: string, films: readonly T[]): T | undefined {
  const [dated] = identity(title);
  const names = dated?.names ?? title.split(/\s+\/\s+/).map(normalizeTitle);
  const matches = films.filter((film) => {
    const prepared = prepareIdentity(film);
    return names.some((name) => prepared.names.has(name)) &&
      (!dated || (matchesTitleAndYear(dated, prepared) && (!prepared.countries.length || matchesCountry(dated, prepared))));
  });
  if (matches.length === 1 && (!dated || matchesCountry(dated, prepareIdentity(matches[0])))) return matches[0];
}
