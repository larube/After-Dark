import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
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

export function matchesEditorialExclusion({ exclusions }: LocalEditorialProfile, film: TmdbFilm) {
  const names = new Set([film.title, film.originalTitle, ...film.aliases].flatMap((title) => title ? [normalizeTitle(title)] : []));
  return exclusions.some(({ names: aliases, year, country }) =>
    film.year === year && aliases.some((alias) => names.has(alias)) &&
    (!country || film.metadata.countries.some((code) => normalizeTitle(countryNames.of(code) ?? code) === country)));
}
