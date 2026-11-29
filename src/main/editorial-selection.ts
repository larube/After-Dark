import { readCatalogue, readHistory, readSelectionExposure, saveRecommendation } from "../db/recommendations";
import type { CinemaDatabase, CinemaTransaction } from "../db/client";
import { franchiseExclusions } from "../db/franchises";
import { signalValue } from "../domain/affinity";
import { hasExplorationDetails } from "../domain/exploration";
import { diagnoseRecommendation, tonightAffinityModel, tonightRanking, type Film, type Signal } from "../domain/recommendation";
import { decadeOf, type TonightPreferences } from "../domain/tonight-preferences";
import { editorialAngles, editorialSuggestionSchema } from "../shared/editorial";
import { recentSelectionLimit, selectionSize, type Criteria, type Recommendation } from "../shared/recommendation";
import { EditorialError, EditorialResponseError, type EditorialProvider } from "./editorial-provider";

const candidateLimit = 48;

function synopsis({ metadata }: Film) {
  return metadata.fullSynopsis?.trim() || metadata.synopsis?.trim() || "";
}

function passages(text: string) {
  // Preserve verbatim slices, without paraphrasing or normalizing the source text.
  return text.match(/[^\n]{1,145}(?=\s|$)|[^\n]{1,145}/g)?.map((part) => part.trim())
    .filter((part) => part.length >= 12).map((text, index) => ({ number: index + 1, text })) ?? [];
}

function filmFacts(film: Film, synopsisLength: number) {
  const { title, year, metadata } = film;
  return {
    title: title.slice(0, 160), year, minutes: metadata.minutes,
    genres: metadata.genres.slice(0, 6).map((genre) => genre.slice(0, 50)), countries: metadata.countries,
    language: metadata.language,
    directors: metadata.directors.slice(0, 3).map((name) => name.slice(0, 80)),
    themes: metadata.keywords.slice(0, 8).map((label) => label.slice(0, 60)),
    passages: passages(synopsis(film).slice(0, synopsisLength)),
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

const failureLabels = {
  truncated: "réponse tronquée", missing_json: "JSON absent", invalid_json: "JSON invalide",
  provider_refusal: "réponse refusée par le fournisseur", invalid_format: "format inattendu",
  empty: "liste vide", unknown_id: "film absent du vivier autorisé",
  duplicate: "film en double", no_longer_eligible: "film devenu inadmissible",
  candidate_excerpt: "passage du candidat introuvable", reference_excerpt: "référence ou passage introuvable",
  director: "réalisation commune non vérifiée", period: "limite de période dépassée",
  selection_limit: "limite de dix propositions dépassée",
} as const;

type Failure = keyof typeof failureLabels;

function validateSuggestions(raw: unknown, pool: { candidate: Candidate; facts: ReturnType<typeof filmFacts> }[],
  profile: ReturnType<typeof tasteProfile>, current: Candidate[], preferences: TonightPreferences) {
  const films: Recommendation["films"] = [];
  const failures: Partial<Record<Failure, number>> = {};
  const reject = (cause: Failure) => { failures[cause] = (failures[cause] ?? 0) + 1; };
  const suggestions = raw && typeof raw === "object" && "suggestions" in raw && Array.isArray(raw.suggestions)
    ? raw.suggestions as unknown[] : undefined;
  if (!suggestions) { reject("invalid_format"); return { films, failures, received: 0 }; }
  if (!suggestions.length) reject("empty");
  const fresh = new Map(current.map((candidate) => [candidate.tmdbId, candidate]));
  const references = new Map(profile.appreciated.map((reference) => [reference.id, reference]));
  const used = new Set<number>();
  let older = 0;
  for (const rawSuggestion of suggestions) {
    if (films.length >= selectionSize) { reject("selection_limit"); continue; }
    const parsed = editorialSuggestionSchema.safeParse(rawSuggestion);
    if (!parsed.success) { reject("invalid_format"); continue; }
    const { id, angle, excerpt, referenceId, referenceExcerpt, uncertainty } = parsed.data;
    const sent = pool[id - 1];
    if (!sent) { reject("unknown_id"); continue; }
    if (used.has(id)) { reject("duplicate"); continue; }
    const candidate = fresh.get(sent.candidate.tmdbId);
    if (!candidate || candidate.film.id !== sent.candidate.film.id) { reject("no_longer_eligible"); continue; }
    const { film, warnings } = candidate;
    const evidence = sent.facts.passages[excerpt - 1]?.text;
    if (!evidence || !synopsis(film).includes(evidence)) { reject("candidate_excerpt"); continue; }
    const reference = referenceId === null ? undefined : references.get(referenceId);
    const referenceEvidence = referenceExcerpt === null ? undefined : reference?.passages[referenceExcerpt - 1]?.text;
    if (referenceId === null ? referenceExcerpt !== null : !referenceEvidence) { reject("reference_excerpt"); continue; }
    if (angle === "direction" && !reference?.directors.some((name) => film.metadata.directors.includes(name))) {
      reject("director");
      continue;
    }
    const period = preferences.period;
    if (period && film.year !== null && film.year > 0 && film.year < period.fromYear) {
      if (older >= period.maxExceptions) { reject("period"); continue; }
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
  return { films, failures, received: suggestions.length };
}

export async function editorialSelection(db: CinemaDatabase, criteria: Criteria, now: Date,
  preferences: TonightPreferences, getProvider: () => Promise<EditorialProvider>) {
  const { candidates, signals, movies } = await editorialPool(db, criteria, now, preferences);
  if (!candidates.length) {
    const result: Recommendation = { films: [], personalized: false, status: "no-match", connection: "cached" };
    return { result, movies };
  }
  const { counts } = await readSelectionExposure(db);
  const pool = shortlist(candidates, counts).map((candidate) => ({ candidate, facts: filmFacts(candidate.film, 620) }));
  const profile = tasteProfile(signals);
  const context = JSON.stringify({
    profile, criteria, period: preferences.period && { fromYear: preferences.period.fromYear, maxExceptions: preferences.period.maxExceptions },
    candidates: pool.map(({ candidate: { film, warnings }, facts }, index) => ({
      id: index + 1, ...facts, neverOffered: !counts.has(film.id),
      warnings: warnings.map((warning) => warning.slice(0, 180)),
    })),
  });
  // Bound the actual UTF-8 request alongside per-field limits and the provider output cap.
  if (Buffer.byteLength(context) > 100_000) throw new EditorialError("Le contexte de la sélection éditoriale est trop volumineux.");
  const provider = await getProvider();
  const causes = new Set<Failure>();
  function report(received: number, accepted: number, failures: Partial<Record<Failure, number>>) {
    for (const cause of Object.keys(failures) as Failure[]) causes.add(cause);
    if (process.env.AFTER_DARK_EDITORIAL_DIAGNOSTIC === "1") {
      console.info("Diagnostic éditorial", JSON.stringify({ received, accepted, rejected: received - accepted, failures }));
    }
  }
  for (const repair of [false, true]) {
    let raw: unknown;
    try {
      raw = await provider(context, repair);
    } catch (error) {
      if (!(error instanceof EditorialResponseError)) throw error;
      report(0, 0, { [error.category]: 1 });
      continue;
    }
    const completed = await db.transaction(async (tx) => {
      const { candidates: current, movies } = await editorialPool(tx, criteria, now, preferences);
      const { films, failures, received } = validateSuggestions(raw, pool, profile, current, preferences);
      report(received, films.length, failures);
      if (!films.length) return;
      const result: Recommendation = {
        films, personalized: !!profile.appreciated.length || !!profile.disappointments.length,
        status: "ready", connection: "online",
      };
      await saveRecommendation(tx, criteria, result, now.toISOString());
      return { result, movies };
    });
    if (completed) return completed;
  }
  const details = [...causes].map((cause) => failureLabels[cause]).join(", ");
  throw new EditorialError(`La réponse de l’IA ne contient aucune proposition éditoriale vérifiable (${details}).`);
}
