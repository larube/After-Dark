import { eq } from "drizzle-orm";
import { cacheFilm, readCatalogue, readHistory, readSelectionExposure, resolveTmdbFilm, saveRecommendation } from "../db/recommendations";
import type { CinemaDatabase, CinemaTransaction } from "../db/client";
import { blockedFranchises, movies, movieTitles } from "../db/schema";
import { franchiseExclusions } from "../db/franchises";
import { affinityDetails, buildAffinity, catalogueFrequency, signalValue } from "../domain/affinity";
import { discoveryLabel } from "../domain/discovery-labels";
import { hasExplorationDetails } from "../domain/exploration";
import { filmFranchise } from "../domain/franchises";
import { normalizeTitle } from "../domain/ratings";
import { eligible, reputationContribution, tonightAffinityModel, type Film, type Signal } from "../domain/recommendation";
import { categoryEvidence, exposureRanks, productionEditorialPolicy } from "../domain/selection-category";
import { AmbiguousMovie } from "../import/profile";
import { decadeOf, type TonightPreferences } from "../domain/tonight-preferences";
import { editorialGenerationLimit, editorialSuggestionSchema } from "../shared/editorial";
import { isClassicSelection, recentSelectionLimit, selectionSize, type Criteria, type Recommendation } from "../shared/recommendation";
import { editorialCategories } from "./editorial-categories";
import { matchesEditorialExclusion } from "./editorial-profile";
import { EditorialError, EditorialResponseError, type EditorialProvider } from "./editorial-provider";
import { TmdbError, type TmdbClient, type TmdbFilm } from "./tmdb";
import type { z } from "zod";

function tasteProfile(signals: Signal[]) {
  const evaluated = signals.flatMap((signal) => {
    const value = signalValue({ ...signal, spontaneous: false, memorable: false, rewatch: false });
    return value === undefined || signal.film.dismissed ? [] : [{ film: signal.film, value }];
  });
  function examples(pool: typeof evaluated, limit: number) {
    const represented = new Set<string>();
    const chosen = [];
    const facets = ({ year, metadata }: Film) => [
      ...metadata.directors.map((name) => "director:" + normalizeTitle(name)),
      ...metadata.genres.map((name) => "genre:" + normalizeTitle(name)),
      ...metadata.countries.map((code) => "country:" + code),
      "decade:" + decadeOf(year),
    ];
    while (pool.length && chosen.length < limit) {
      let index = 0;
      let diversity = -1;
      for (const [i, { film }] of pool.entries()) {
        const fresh = facets(film).filter((facet) => !represented.has(facet)).length;
        if (fresh <= diversity) continue;
        diversity = fresh;
        index = i;
      }
      const [{ film }] = pool.splice(index, 1);
      const { metadata } = film;
      for (const facet of facets(film)) represented.add(facet);
      chosen.push({
        id: chosen.length + 1, title: film.title.slice(0, 160), year: film.year,
        countries: metadata.countries, language: metadata.language,
        genres: metadata.genres.slice(0, 6).map((value) => value.slice(0, 60)),
        directors: metadata.directors.slice(0, 3).map((value) => value.slice(0, 100)),
        themes: metadata.keywords.slice(0, 8).map((value) => value.slice(0, 70)),
        synopsis: (metadata.fullSynopsis || metadata.synopsis || "").slice(0, 320),
      });
    }
    return chosen;
  }
  return {
    appreciated: examples(evaluated.filter(({ value }) => value >= 0.65).sort((a, b) => b.value - a.value), 12),
    disappointments: examples(evaluated.filter(({ value }) => value <= -0.5).sort((a, b) => a.value - b.value), 5),
  };
}

type Suggestion = z.infer<typeof editorialSuggestionSchema>;

function reasonFor(reason: Suggestion["reason"], { metadata }: TmdbFilm, profile: ReturnType<typeof tasteProfile>) {
  const genreLabel = (label: string) => discoveryLabel({ key: "genre", label }) ?? label;
  const genreKeys = new Map(metadata.genres.map((value) => [normalizeTitle(genreLabel(value)), genreLabel(value)]));
  const references = profile.appreciated.map((reference) => {
    const directors = metadata.directors.filter((name) => reference.directors.some((value) => normalizeTitle(value) === normalizeTitle(name)));
    const themes = metadata.keywords.filter((name) => discoveryLabel({ key: "keyword", label: name }, true) &&
      reference.themes.some((value) => normalizeTitle(value) === normalizeTitle(name)));
    const genres = [...new Set(reference.genres.flatMap((name) => genreKeys.get(normalizeTitle(genreLabel(name))) ?? []))];
    const countries = metadata.countries.filter((country) => reference.countries.includes(country));
    return { reference, directors, themes, genres, countries };
  });
  const cited = references.find(({ reference }) => reference.id === reason.referenceId);
  const exact = (values: string[] | undefined, label: string) => values?.find((value) => normalizeTitle(value) === normalizeTitle(label));
  if (cited && reason.trait) {
    const director = reason.kind === "director" && exact(cited.directors, reason.trait);
    if (director) return `Si tu as aimé ${cited.reference.title}, une autre réalisation de ${director} pourrait t’intéresser.`;
    const theme = reason.kind === "theme" && exact(cited.themes, reason.trait);
    if (theme) return `Comme ${cited.reference.title}, ce film aborde le thème « ${discoveryLabel({ key: "keyword", label: theme }, true)} ». Une autre approche qui pourrait t’intéresser.`;
  }

  // If the model’s proposed link is unverifiable, prefer an exact credit or a specific common theme.
  const direction = references.find(({ directors }) => directors.length);
  if (direction) return `Si tu as aimé ${direction.reference.title}, une autre réalisation de ${direction.directors[0]} pourrait t’intéresser.`;
  const thematic = references.find(({ themes }) => themes.length);
  if (thematic) {
    const theme = discoveryLabel({ key: "keyword", label: thematic.themes[0] }, true);
    return `Comme ${thematic.reference.title}, ce film est associé au thème « ${theme} ». Une autre approche qui pourrait t’intéresser.`;
  }
  const hybrid = references.find(({ genres }) => genres.length > 1);
  if (hybrid) return `Si tu as aimé ${hybrid.reference.title}, retrouve cette association de genres · ${hybrid.genres.slice(0, 2).join(" et ")}.`;
  const national = references.find(({ genres, countries }) => genres.length && countries.length);
  if (national) {
    const country = discoveryLabel({ key: "country", label: national.countries[0] });
    return `Si tu as aimé ${national.reference.title}, voici une autre piste · ${national.genres[0]}, pays de production commun : ${country}.`;
  }
  const citedGenre = cited && reason.kind === "genre" && reason.trait && exact(cited.genres, genreLabel(reason.trait));
  if (citedGenre) return `Si tu as aimé ${cited.reference.title}, ce film pourrait t’intéresser par son genre · ${citedGenre}.`;
  return "Piste découverte proposée à partir de ton profil. Le rapprochement avec un film apprécié reste à confirmer.";
}

const failureLabels = {
  truncated: "réponse tronquée", missing_json: "JSON absent", invalid_json: "JSON invalide",
  provider_refusal: "réponse refusée par le fournisseur", invalid_format: "format inattendu",
  empty: "liste vide", duplicate: "doublon", ambiguous: "identité ambiguë", unmatched: "film non confirmé par TMDB",
  no_longer_eligible: "film exclu ou incompatible", period: "limite de période dépassée",
  category_evidence: "preuves éditoriales insuffisantes pour la catégorie",
  supplement_unavailable: "complément indisponible",
  profile_exclusion: "film vu ou refusé dans le profil éditorial",
  known_exclusion: "identité déjà exclue dans le catalogue",
  proposal_limit: "limite de propositions reçues",
  selection_limit: "limite de sélection atteinte", budget: "budget de vérification atteint", tmdb: "vérification TMDB interrompue",
} as const;
type Failure = keyof typeof failureLabels;

export async function editorialSelection(db: CinemaDatabase, criteria: Criteria, now: Date,
  preferences: TonightPreferences, getProvider: () => Promise<EditorialProvider>,
  getClient: () => Promise<TmdbClient | undefined>, cancellation?: AbortSignal) {
  const category = criteria.discoveryAi && isClassicSelection(criteria.selectionCategory) ? criteria.selectionCategory : undefined;
  const categoryPeriod = category ? editorialCategories[category].period : undefined;
  const period = categoryPeriod === undefined ? preferences.period : categoryPeriod;
  const referenceDate = now.toISOString().slice(0, 10);
  const client = await getClient().catch((error: unknown) => {
    if (error instanceof TmdbError) throw new EditorialError("Configure un jeton TMDB valide pour la Découverte éditoriale.");
    throw error;
  });
  if (!client) throw new EditorialError("La Découverte éditoriale ouverte exige un jeton TMDB pour vérifier les films.");
  const { signals } = await readCatalogue(db);
  const profile = tasteProfile(signals);
  const provider = await getProvider();
  const editorialProfile = provider.localProfile;
  const context = { profile, editorialProfile: editorialProfile?.taste, criteria, period: period && {
    fromYear: period.fromYear, maxExceptions: period.maxExceptions,
  } };
  const failures: Partial<Record<Failure, number>> = {};
  const reject = (cause: Failure, count = 1) => { failures[cause] = (failures[cause] ?? 0) + count; };
  const verified: { film: TmdbFilm; reason: Suggestion["reason"] }[] = [];
  const queried = new Map<string, { originalTitle: string; year: number }>();
  const identities = new Set<number>();
  const deadline = Date.now() + 75_000;
  let tmdbTimeLeft = 30_000;
  let received = 0;
  let calls = 0;
  let usableResponse = false;
  let interrupted = false;

  while (calls < 2 && !interrupted && tmdbTimeLeft > 0 && Date.now() < deadline && !cancellation?.aborted) {
    const supplement = usableResponse;
    const request = supplement ? { ...context, alreadyProposed: [...queried.values()] } : context;
    calls++;
    let raw: unknown;
    try {
      raw = await provider(JSON.stringify(request), calls === 2 && !supplement, category);
    } catch (error) {
      if (error instanceof EditorialResponseError) {
        reject(error.category);
        continue;
      }
      if (!supplement || !(error instanceof EditorialError) || cancellation?.aborted) throw error;
      reject("supplement_unavailable");
      break;
    }
    const rows = raw && typeof raw === "object" && "suggestions" in raw && Array.isArray(raw.suggestions) ? raw.suggestions : undefined;
    if (!rows?.length) {
      reject(rows ? "empty" : "invalid_format");
      continue;
    }
    received += rows.length;
    const suggestions = rows.slice(0, editorialGenerationLimit).flatMap((row) => {
      const parsed = editorialSuggestionSchema.safeParse(row);
      if (!parsed.success) { reject("invalid_format"); return []; }
      return [parsed.data];
    });
    if (rows.length > editorialGenerationLimit) reject("proposal_limit", rows.length - editorialGenerationLimit);
    if (!suggestions.length) continue;
    usableResponse = true;
    const started = Date.now();
    const stopAt = Math.min(deadline, started + tmdbTimeLeft);
    const shouldPause = () => Date.now() >= stopAt || cancellation?.aborted === true;
    for (const [index, suggestion] of suggestions.entries()) {
      if (shouldPause()) {
        reject("budget", suggestions.length - index);
        break;
      }
      const key = normalizeTitle(suggestion.originalTitle) + ":" + suggestion.year;
      if (queried.has(key)) { reject("duplicate"); continue; }
      queried.set(key, { originalTitle: suggestion.originalTitle, year: suggestion.year });
      try {
        const match = await client.matchEditorialFilm(suggestion.originalTitle, suggestion.year, suggestion.director, shouldPause, identities);
        if (match.status !== "matched") { reject(match.status); continue; }
        if (identities.has(match.film.tmdbId)) { reject("duplicate"); continue; }
        identities.add(match.film.tmdbId);
        verified.push({ film: match.film, reason: suggestion.reason });
      } catch (error) {
        if (!(error instanceof TmdbError)) throw error;
        reject("tmdb", suggestions.length - index);
        interrupted = true;
        break;
      }
    }
    tmdbTimeLeft -= Date.now() - started;
    if (calls < 2 && !interrupted && tmdbTimeLeft > 0 && !cancellation?.aborted) {
      const { ready } = await db.transaction((tx) => eligibleFilms(tx, () => {}));
      const older = period ? ready.filter(({ film }) => film.year !== undefined && film.year < period.fromYear).length : 0;
      if (ready.length - Math.max(0, older - (period?.maxExceptions ?? 0)) >= selectionSize) break;
    }
  }

  function report(accepted: number) {
    if (process.env.AFTER_DARK_EDITORIAL_DIAGNOSTIC === "1") {
      console.info("Diagnostic éditorial", JSON.stringify({
        ...(category ? { category } : {}),
        editorialProfileLoaded: editorialProfile !== undefined, calls, received, matched: verified.length, accepted, rejected: received - accepted, failures,
      }));
    }
  }

  if (cancellation?.aborted) throw new EditorialError("La sélection éditoriale a été interrompue.");
  if (!usableResponse) {
    report(0);
    const details = Object.keys(failures).map((key) => failureLabels[key as Failure]).join(", ");
    throw new EditorialError(`La réponse de l’IA ne contient aucune proposition éditoriale vérifiable (${details}).`);
  }
  async function eligibleFilms(tx: CinemaTransaction, record: typeof reject) {
    const state = await readCatalogue(tx);
    const { recent } = await readHistory(tx, recentSelectionLimit);
    const { counts } = await readSelectionExposure(tx);
    const blocked = await franchiseExclusions(tx, state.movies);
    const keys = new Set((await tx.select({ key: blockedFranchises.key }).from(blockedFranchises)).map(({ key }) => key));
    const known = new Map(state.catalogue.map((film) => [film.id, film]));
    const policy = { excludedIds: blocked, referenceDate };
    const gems = category === "gems" ? {
      catalogue: state.catalogue.filter((film) => eligible(film, criteria, policy)),
      traits: buildAffinity(state.signals, undefined, true),
      frequency: catalogueFrequency(state.catalogue),
    } : undefined;
    // A direct TMDB hit may point to a second local row. Also check exact titles
    // and TMDB aliases against excluded identities, without merging either row.
    const excluded = new Map<string, Set<number | null>>();
    for (const { normalizedTitle, movieId } of await tx.select().from(movieTitles)) {
      const film = known.get(movieId);
      if (!film || !(film.status === "seen" || film.dismissed || blocked.has(movieId) || recent.has(movieId))) continue;
      const years = excluded.get(normalizedTitle) ?? new Set<number | null>();
      years.add(film.year);
      excluded.set(normalizedTitle, years);
    }
    const ready = [];
    const used = new Set<number>();
    for (const { film, reason } of verified) {
      if (editorialProfile && matchesEditorialExclusion(editorialProfile, film)) {
        record("profile_exclusion");
        continue;
      }
      const year = film.year;
      const years = film.releaseYears.filter((other) => year !== undefined && Math.abs(other - year) <= 1);
      if ([film.title, film.originalTitle, ...film.aliases].some((title) => {
        const matches = title && excluded.get(normalizeTitle(title));
        return matches && [...matches].some((localYear) => localYear === null || localYear === year || years.includes(localYear));
      })) {
        record("known_exclusion");
        continue;
      }
      let local;
      try {
        local = await resolveTmdbFilm(tx, film);
      } catch (error) {
        if (!(error instanceof AmbiguousMovie)) throw error;
        record("ambiguous");
        continue;
      }
      const existing = local && known.get(local.id);
      const franchise = filmFranchise({ tmdbId: film.tmdbId, metadata: { tmdb: { source: "TMDB", data: film.metadata } } });
      const candidate: Film = { ...existing, id: local?.id ?? 0, title: film.title, year: film.year ?? null, metadata: film.metadata };
      if ((local && (!existing || recent.has(local.id))) || (franchise && keys.has(franchise.key)) ||
        !eligible(candidate, criteria, policy) ||
        !hasExplorationDetails(candidate)) {
        record("no_longer_eligible");
        continue;
      }
      if (category === "classics" || gems) {
        // Compare each verified film against the same local reference. Replace its cached
        // version if present so neither stale popularity nor other proposals change its rank.
        const lessExposedThan = gems && exposureRanks([
          ...gems.catalogue.filter(({ id }) => id !== candidate.id), candidate,
        ]).get(candidate.id);
        const affinity = gems ? affinityDetails(candidate, gems.traits, tonightAffinityModel, gems.frequency).score : 0;
        const evidence = categoryEvidence(category, candidate, referenceDate,
          reputationContribution(candidate.metadata.reputation), affinity, lessExposedThan, productionEditorialPolicy);
        if (!evidence.accepted) {
          record("category_evidence");
          continue;
        }
      }
      if (local && used.has(local.id)) { record("duplicate"); continue; }
      if (local) used.add(local.id);
      ready.push({ film, local, reason, exposed: local !== undefined && counts.has(local.id) });
    }
    return { ready, state };
  }

  const completed = await db.transaction(async (tx) => {
    const { ready, state } = await eligibleFilms(tx, reject);
    const films: Recommendation["films"] = [];
    let older = 0;
    const olderLimit = period?.maxExceptions ?? Infinity;
    // Keep the editorial order. Prefer an unseen-in-history alternative only among adjacent proposals.
    for (let i = 0; i + 1 < ready.length; i += 2) {
      if (ready[i].exposed && !ready[i + 1].exposed) [ready[i], ready[i + 1]] = [ready[i + 1], ready[i]];
    }
    for (const { film, local, reason } of ready) {
      if (films.length >= selectionSize) { reject("selection_limit"); continue; }
      const old = period !== null && film.year !== undefined && film.year < period.fromYear;
      if (old && older >= olderLimit) { reject("period"); continue; }
      if (!await cacheFilm(tx, film, local?.id)) { reject("ambiguous"); continue; }
      const stored = await tx.select().from(movies).where(eq(movies.tmdbId, film.tmdbId)).get();
      if (!stored) throw new Error("Film éditorial absent après vérification.");
      films.push({ id: stored.id, title: stored.displayTitle, year: film.year ?? null, metadata: film.metadata,
        category: "safe", reasons: [reasonFor(reason, film, profile)], warnings: [] });
      older += Number(old);
    }
    if (cancellation?.aborted) throw new EditorialError("La sélection éditoriale a été interrompue.");
    const result: Recommendation = {
      films, personalized: !!profile.appreciated.length || !!profile.disappointments.length,
      status: films.length ? "ready" : "no-match", connection: "online",
    };
    if (films.length) await saveRecommendation(tx, criteria, result, now.toISOString());
    return { result, movies: films.length ? await tx.select().from(movies).all() : state.movies };
  });
  report(completed.result.films.length);
  if (!completed.result.films.length && failures.tmdb) throw new EditorialError("TMDB n’a pas pu terminer la vérification de cette séance.");
  return completed;
}
