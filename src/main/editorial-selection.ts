import { readCatalogue, readHistory, readSelectionExposure, saveRecommendation } from "../db/recommendations";
import type { CinemaDatabase, CinemaTransaction } from "../db/client";
import { franchiseExclusions } from "../db/franchises";
import { signalValue } from "../domain/affinity";
import { hasExplorationDetails } from "../domain/exploration";
import { diagnoseRecommendation, tonightAffinityModel, tonightRanking, type Film, type Signal } from "../domain/recommendation";
import { decadeOf, type TonightPreferences } from "../domain/tonight-preferences";
import { editorialAngles, editorialReplySchema } from "../shared/editorial";
import { recentSelectionLimit, type Criteria, type Recommendation } from "../shared/recommendation";
import { EditorialError, type EditorialProvider } from "./editorial-provider";

const candidateLimit = 48;

function filmFacts({ title, year, metadata }: Film, synopsisLength: number) {
  return {
    title: title.slice(0, 160), year, minutes: metadata.minutes,
    genres: metadata.genres.slice(0, 6).map((genre) => genre.slice(0, 50)), countries: metadata.countries,
    language: metadata.language,
    directors: metadata.directors.slice(0, 3).map((name) => name.slice(0, 80)),
    themes: metadata.keywords.slice(0, 8).map((label) => label.slice(0, 60)),
    synopsis: (metadata.fullSynopsis?.trim() || metadata.synopsis?.trim() || "").slice(0, synopsisLength),
  };
}

function tasteProfile(signals: Signal[]) {
  const evaluated = signals.flatMap((signal) => {
    const value = signalValue({ ...signal, spontaneous: false, memorable: false, rewatch: false });
    return value === undefined || signal.film.dismissed ? [] : [{ ...signal, value }];
  });
  function examples(pool: typeof evaluated, limit: number) {
    const directors = new Set<string>();
    const chosen = [];
    while (pool.length && chosen.length < limit) {
      const index = pool.findIndex(({ film }) => !film.metadata.directors.some((name) => directors.has(name)));
      const [{ film }] = pool.splice(Math.max(0, index), 1);
      chosen.push({ id: chosen.length + 1, ...filmFacts(film, 420) });
      for (const name of film.metadata.directors) directors.add(name);
    }
    return chosen;
  }
  return {
    appreciated: examples(evaluated.filter(({ value }) => value >= 0.65).sort((a, b) => b.value - a.value), 8),
    disappointments: examples(evaluated.filter(({ value }) => value <= -0.5).sort((a, b) => a.value - b.value), 4),
  };
}

async function editorialPool(db: CinemaDatabase | CinemaTransaction, criteria: Criteria, now: Date, preferences: TonightPreferences) {
  const { catalogue, signals, movies } = await readCatalogue(db);
  const { recent } = await readHistory(db, recentSelectionLimit);
  const excludedIds = await franchiseExclusions(db, movies);
  const trace = diagnoseRecommendation(catalogue, signals, { ...criteria, selectionCategory: "personal" }, recent,
    { referenceDate: now.toISOString().slice(0, 10), excludedIds }, tonightAffinityModel, tonightRanking, preferences, 0);
  const rejected = new Set(trace.exclusions.filter(({ excluded }) => excluded).map(({ id }) => id));
  const tmdbIds = new Map(movies.map(({ id, tmdbId }) => [id, tmdbId]));
  const films = new Map(catalogue.map((film) => [film.id, film]));
  const candidates = trace.base.flatMap(({ id, warnings }) => {
    const film = films.get(id)!;
    const tmdbId = tmdbIds.get(id);
    return rejected.has(id) || !tmdbId || tmdbId <= 0 || !hasExplorationDetails(film) ? [] : [{ film, tmdbId, warnings }];
  });
  return { candidates, signals, movies };
}

type Candidate = Awaited<ReturnType<typeof editorialPool>>["candidates"][number];

function shortlist(candidates: Candidate[], counts: ReadonlyMap<number, number>) {
  const selected: Candidate[] = [];
  const represented = new Set<string>();
  const traits = ({ film }: Candidate) => [
    ...film.metadata.genres.map((name) => "genre:" + name),
    ...film.metadata.directors.map((name) => "director:" + name),
    ...film.metadata.countries.map((code) => "country:" + code),
    ...(decadeOf(film.year) === null ? [] : ["decade:" + decadeOf(film.year)]),
  ];
  const pool = [...candidates].sort((a, b) => Number(counts.has(a.film.id)) - Number(counts.has(b.film.id)));
  while (pool.length && selected.length < candidateLimit) {
    // Alternate a top-ranked candidate with a different set of already documented traits.
    let index = 0;
    if (selected.length % 2) {
      let best = -1;
      const exposed = counts.has(pool[0].film.id);
      for (const [i, candidate] of pool.entries()) {
        if (counts.has(candidate.film.id) !== exposed) break;
        const tags = traits(candidate);
        const coverage = tags.length ? tags.filter((tag) => !represented.has(tag)).length / tags.length : 0;
        if (coverage <= best) continue;
        index = i;
        best = coverage;
      }
    }
    const [candidate] = pool.splice(index, 1);
    selected.push(candidate);
    for (const tag of traits(candidate)) represented.add(tag);
  }
  return selected;
}

function validateSuggestions(raw: unknown, pool: ReturnType<typeof shortlist>, profile: ReturnType<typeof tasteProfile>,
  current: Candidate[], preferences: TonightPreferences) {
  const reply = editorialReplySchema.safeParse(raw);
  if (!reply.success) return { valid: false, films: [] };
  const allowed = new Map(pool.map((candidate) => [candidate.tmdbId, candidate]));
  const fresh = new Map(current.map((candidate) => [candidate.tmdbId, candidate]));
  const references = new Map(profile.appreciated.map((reference) => [reference.id, reference]));
  const used = new Set<number>();
  const films: Recommendation["films"] = [];
  let older = 0;
  let valid = true;
  for (const { id, angle, evidence, referenceId, referenceEvidence, uncertainty } of reply.data.suggestions) {
    const sent = allowed.get(id);
    const candidate = fresh.get(id);
    const reference = referenceId === null ? undefined : references.get(referenceId);
    const facts = candidate && filmFacts(candidate.film, 620);
    if (!sent || !candidate || candidate.film.id !== sent.film.id || !facts || used.has(id) ||
      !filmFacts(sent.film, 620).synopsis.includes(evidence) || !facts.synopsis.includes(evidence) ||
      (referenceId !== null && (!reference || !referenceEvidence || !reference.synopsis.includes(referenceEvidence))) ||
      (referenceId === null && referenceEvidence !== null) ||
      (angle === "direction" && !reference?.directors.some((name) => facts.directors.includes(name)))) {
      valid = false;
      continue;
    }
    const { film, warnings } = candidate;
    const period = preferences.period;
    if (period && film.year !== null && film.year > 0 && film.year < period.fromYear) {
      if (older >= period.maxExceptions) {
        valid = false;
        continue;
      }
      older++;
    }
    used.add(id);
    const angleLabel = editorialAngles[angle];
    const reasons = [`${angleLabel} · « ${evidence} »`];
    if (reference && referenceEvidence) reasons[0] += ` À rapprocher de ${reference.title} · « ${referenceEvidence} ».`;
    const reserve = uncertainty === "limited_evidence" ? "Piste éditoriale fondée sur des informations limitées."
      : uncertainty === "different_tone" ? "Le ton pourrait différer de celui des films appréciés." : undefined;
    films.push({ id: film.id, title: film.title, year: film.year, metadata: film.metadata,
      category: "safe", reasons, warnings: reserve ? [...warnings, reserve] : warnings });
  }
  return { valid, films };
}

export async function editorialSelection(db: CinemaDatabase, criteria: Criteria, now: Date,
  preferences: TonightPreferences, getProvider: () => Promise<EditorialProvider>) {
  const { candidates, signals, movies } = await editorialPool(db, criteria, now, preferences);
  if (!candidates.length) {
    const result: Recommendation = { films: [], personalized: false, status: "no-match", connection: "cached" };
    return { result, movies };
  }
  const { counts } = await readSelectionExposure(db);
  const pool = shortlist(candidates, counts);
  const profile = tasteProfile(signals);
  const context = JSON.stringify({
    profile, criteria, period: preferences.period && { fromYear: preferences.period.fromYear, maxExceptions: preferences.period.maxExceptions },
    candidates: pool.map(({ film, tmdbId, warnings }) => ({
      id: tmdbId, ...filmFacts(film, 620), neverOffered: !counts.has(film.id),
      warnings: warnings.map((warning) => warning.slice(0, 180)),
    })),
  });
  // Bound the actual UTF-8 request alongside per-field limits and the provider output cap.
  if (Buffer.byteLength(context) > 100_000) throw new EditorialError("Le contexte de la sélection éditoriale est trop volumineux.");
  const provider = await getProvider();
  let fallback: unknown;
  for (const repair of [false, true]) {
    const raw = await provider(context, repair);
    const completed = await db.transaction(async (tx) => {
      const { candidates: current, movies } = await editorialPool(tx, criteria, now, preferences);
      let parsed = validateSuggestions(raw, pool, profile, current, preferences);
      if (!repair && !parsed.valid) {
        fallback = parsed.films.length ? raw : undefined;
        return;
      }
      if (fallback !== undefined && (!parsed.valid || !parsed.films.length)) {
        const prior = validateSuggestions(fallback, pool, profile, current, preferences);
        if (prior.films.length > parsed.films.length) parsed = prior;
      }
      if (!parsed.films.length && !parsed.valid) return;
      const result: Recommendation = {
        films: parsed.films, personalized: !!profile.appreciated.length || !!profile.disappointments.length,
        status: parsed.films.length ? "ready" : "no-match", connection: "online",
      };
      if (result.films.length) await saveRecommendation(tx, criteria, result, now.toISOString());
      return { result, movies };
    });
    if (completed) return completed;
  }
  throw new EditorialError("La réponse de l’IA ne contient aucune proposition éditoriale vérifiable.");
}
