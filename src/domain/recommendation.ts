import type { Criteria, Metadata, Recommendation } from "../shared/recommendation";
import { classifyContent, todayUtc, type CandidatePolicy } from "./candidate-quality";
import { decadeOf, tonightDefaults, type TonightPreferences } from "./tonight-preferences";
import { type EditorialExperiment, type EditorialPolicy, productionEditorialPolicy, categoryEvidence, exposureRanks, selectionGenreExclusions, reputationPriorVotes } from "./selection-category";
import { exposurePenalty, renewalMargin, type SelectionExposure } from "./selection-renewal";
import { compositionWinner } from "./selection-composition";
import { normalizeTitle } from "./ratings";
import { explorationPicker, explorationReferences, explorationSupport, hasExplorationDetails } from "./exploration";

import { affinityDetails, buildAffinity, catalogueFrequency, features, type TonightAffinityModel } from "./affinity";
export { affinityFor, buildAffinity, qualitativeWeights } from "./affinity";

export const legacyEngineVersion = "1.3.0";
export const previousEditorialEngineVersion = "1.5.0";
export const previousGenreEngineVersion = "1.6.0";
export const previousCompositionEngineVersion = "1.7.0";
export const previousRenewalEngineVersion = "1.8.0";
export const engineVersion = "1.9.0";
export const tonightAffinityModel = "personal" as const;
export const tonightRanking = "relevance-personal" as const;
export type RankingPolicy = "legacy" | "relevance-initial" | "relevance" | "relevance-personal";
const usesTonightPreferences = (ranking: RankingPolicy) => ranking === "relevance" || ranking === "relevance-personal";
const personalAffinityFloor = 1;
const affinityWeight = 1.6;
export type Film = {
  id: number; title: string; year: number | null; metadata: Metadata;
  dismissed?: boolean;
  status?: "seen" | "unseen" | "unknown";
};
export type Signal = {
  film: Film;
  ratings: { numeric?: number; qualitative?: string }[];
  spontaneous: boolean; memorable: boolean; rewatch: boolean;
};

const moodGenres = {
  laugh: ["comedie", "comedy"],
  tension: ["thriller", "crime", "mystere", "mystery"],
  strange: ["horreur", "horror", "fantastique", "fantasy"],
  emotion: ["drame", "drama", "romance"],
  immersion: ["aventure", "adventure", "science fiction", "guerre", "war"],
};
const moodKeywords = {
  laugh: ["dark comedy", "satire", "absurd humor"],
  tension: ["suspense", "psychological thriller", "paranoia"],
  strange: ["surrealism", "body horror", "absurdism"],
  emotion: ["grief", "friendship", "family relationships"],
  immersion: ["survival", "epic", "space travel"],
};

function moodEvidence(metadata: Metadata, mood: keyof typeof moodGenres) {
  const genres = metadata.genres.filter((genre) => moodGenres[mood].includes(normalizeTitle(genre)));
  const keywords = metadata.keywords.filter((keyword) => moodKeywords[mood].includes(normalizeTitle(keyword)));
  return { weight: Math.min(4, genres.length * 2 + keywords.length * 3), labels: [...keywords, ...genres] };
}

function eligibility(film: Film, criteria: Criteria) {
  const { countries, language, minutes } = film.metadata;
  return {
    seen: film.status === "seen",
    dismissed: film.dismissed === true,
    country: !!criteria.requiredCountries.length && !countries.some((country) => criteria.requiredCountries.includes(country)),
    language: !!criteria.requiredLanguages.length && (language === undefined || !criteria.requiredLanguages.includes(language)),
    duration: criteria.maxMinutes !== undefined && (minutes === undefined || !(minutes <= criteria.maxMinutes)),
  };
}

function candidateEligibility(film: Film, criteria: Criteria, policy: CandidatePolicy) {
  const quality = classifyContent(film.metadata, policy.referenceDate);
  const content = policy.mode !== "legacy" && quality.exclusionReasons.length > 0;
  return { quality, causes: {
    ...eligibility(film, criteria), content, blocked: policy.excludedIds?.has(film.id) ?? false,
    ...(policy.profileExcludedIds?.has(film.id) ? { profile_exclusion: true } : {}),
    ...(criteria.selectionCategory === "exploration" ? { missingExplorationDetails: !hasExplorationDetails(film) } : {}),
    ...(criteria.selectionCategory ? selectionGenreExclusions(film, criteria.selectionCategory, policy.genreTagsOnly) : {}),
  } };
}

export function eligible(film: Film, criteria: Criteria, policy: CandidatePolicy = { referenceDate: todayUtc() }) {
  return !Object.values(candidateEligibility(film, criteria, policy).causes).some(Boolean);
}

// Shrink the community average towards a neutral 6.5, using 50 prior votes.
function reputationContribution(reputation: Metadata["reputation"]) {
  if (!reputation || reputation.count === 0) return 0;
  const adjusted = (reputation.average - 6.5) * (reputation.count / (reputation.count + reputationPriorVotes));
  return Math.max(-3, Math.min(3, 1.5 * adjusted));
}

function scoreFilm(film: Film, criteria: Criteria, traits: ReturnType<typeof buildAffinity>, model: TonightAffinityModel, ranking: RankingPolicy, preferences: TonightPreferences, referenceDate: string,
  editorial: EditorialPolicy, frequency?: ReturnType<typeof catalogueFrequency>, lessExposedThan?: number) {
  const { metadata } = film;
  const affinity = affinityDetails(film, traits, model, frequency);
  const mood = criteria.mood === "surprise" ? undefined : moodEvidence(metadata, criteria.mood);
  const avoided = criteria.avoid ? moodEvidence(metadata, criteria.avoid) : undefined;
  const preferredCountry = metadata.countries.some((code) => criteria.preferredCountries.includes(code));
  const preferredLanguage = !!metadata.language && criteria.preferredLanguages.includes(metadata.language);
  const duration = metadata.minutes;
  const energy = criteria.energy === "low" && duration !== undefined ? duration <= 100 ? 0.7 : duration > 135 ? -0.7 : 0 : 0;
  const exploration = metadata.popularity === undefined ? 0 : 1 / (1 + metadata.popularity / 10);
  const reputation = ranking === "legacy" ? 0 : reputationContribution(metadata.reputation);
  const period = usesTonightPreferences(ranking) ? preferences.period : null;
  const older = !!period && film.year !== null && film.year > 0 && film.year < period.fromYear;
  const classicPeriod = criteria.selectionCategory === "classics" ? editorial.classics.period : "current";
  const periodScale = classicPeriod === "half" ? 0.5 : Number(classicPeriod !== "none" && classicPeriod !== "no-decade");
  const periodMismatch = classicPeriod === "current" && older && affinity.score < period.minimumAffinity &&
    !((mood?.weight ?? 0) >= 2 && reputation >= period.minimumReputationWithMood);
  const animation = usesTonightPreferences(ranking) && metadata.genres.some((genre) => normalizeTitle(genre) === "animation");
  // Keep the evidence gate on the original scale. Soft adjustments affect ordering.
  const reputationWeight = ranking !== "legacy" && ranking !== "relevance-initial" && reputation > 0
    ? 0.65 * (ranking === "relevance-personal" ? 1 - Math.min(1, Math.max(0, affinity.score)) : 1)
    : 1;
  const category = categoryEvidence(criteria.selectionCategory, film, referenceDate, reputation, affinity.score, lessExposedThan, editorial);
  const reasons = [
    ...(category.accepted && category.reason ? [category.reason] : []),
    ...(metadata.reputation && reputation >= 1.5 && reputationWeight > 0 ? [`Avis TMDB favorables, pondérés par le nombre de votes (${metadata.reputation.count}).`] : []),
    ...(ranking === "legacy" && criteria.mood === "surprise" && exploration >= 0.5 ? ["Popularité TMDB modérée, favorisée en mode Surprends-moi."] : []),
    ...(mood?.labels.length ? [`Indices pour ce mood dans les métadonnées : ${mood.labels.join(", ")}.`] : []),
    ...(affinity.positive.length ? [`Traits associés à vos appréciations positives : ${affinity.positive.join(", ")}.`] : []),
    ...(preferredCountry ? ["Pays de production parmi vos préférences."] : []),
    ...(preferredLanguage ? ["Langue originale parmi vos préférences."] : []),
    ...(energy > 0 ? ["Durée courte pour une soirée à faible énergie."] : []),
  ];
  const warnings = [
    ...(avoided?.weight ? [`Moins prioritaire : indices de l’ambiance que vous préférez éviter (${avoided.labels.join(", ")}).`] : []),
    ...(mood && !mood.weight ? ["Les métadonnées donnent peu d’indices sur le mood demandé."] : []),
    ...(energy < 0 ? ["Séance longue pour une soirée à faible énergie."] : []),
    ...(affinity.negative.length ? [`Traits associés aussi à des appréciations négatives : ${affinity.negative.join(", ")}.`] : []),
  ];
  const evidence = {
    affinity: affinity.score * affinityWeight, mood: (mood?.weight ?? 0) * 1.4,
    country: Number(preferredCountry) * 1.4, language: Number(preferredLanguage) * 1.2,
    energy, avoided: -(avoided?.weight ?? 0) * 1.5,
    exploration: ranking === "legacy" ? exploration * (criteria.mood === "surprise" ? 1.5 : 0.5) : 0,
    reputation,
  };
  const evidenceScore = Object.values(evidence).reduce((total, value) => total + value, 0);
  const contributions = {
    ...evidence, reputation: reputation * reputationWeight,
    ...(category.boost && category.accepted ? { selectionCategory: category.boost } : {}),
    ...(criteria.selectionCategory === "gems" && editorial.gems.affinityScale !== undefined
      ? { editorialAffinity: evidence.affinity * (editorial.gems.affinityScale - 1) } : {}),
    period: older && periodScale ? -period.penalty * periodScale : 0,
    animation: animation && preferences.animationPenalty ? -preferences.animationPenalty : 0,
  };
  const score = Object.values(contributions).reduce((total, value) => total + value, 0);
  const convincing = (ranking === "legacy" ||
    (evidenceScore >= 1.5 && (affinity.score >= personalAffinityFloor || (mood?.weight ?? 0) >= 2 || reputation >= 1.5))) &&
    (criteria.selectionCategory !== "exploration" || affinity.score >= personalAffinityFloor - preferences.repeatedDecadePenalty / affinityWeight);
  return {
    convincing, categoryAccepted: category.accepted, older, periodMismatch, decade: decadeOf(film.year),
    film, affinity: affinity.score, exploration, reasons, warnings,
    details: { affinity, contributions, mood, avoided,
      ...(category.checks ? { categoryChecks: category.checks } : {}),
      ...(criteria.selectionCategory === "gems" ? { lessExposedThan: lessExposedThan ?? null } : {}),
    },
    score,
    traits: new Set(features(metadata).map((feature) => feature.id)),
  };
}

type Ranked = ReturnType<typeof scoreFilm>;
function diversityPenalty(candidate: Ranked, selected: Ranked[]) {
  return Math.max(0, ...selected.map((film) => {
    const overlap = [...candidate.traits].filter((trait) => film.traits.has(trait)).length;
    const sameLanguage = !!candidate.film.metadata.language && candidate.film.metadata.language === film.film.metadata.language;
    return overlap / Math.max(1, Math.min(candidate.traits.size, film.traits.size)) * 3 + Number(sameLanguage) * 0.6;
  }));
}

type Category = Recommendation["films"][number]["category"];
type DiagnosticPriority = (filmId: number) => number;
type EditorialTiebreak = { priority: DiagnosticPriority };
type Trace = {
  base: Ranked[];
  weak: Set<number>;
  categoryMismatch: Set<number>;
  periodMismatch: Set<number>;
  periodLimit: Set<number>;
  steps: Step[];
  candidates: ReturnType<typeof candidateEligibility>[];
};
type Step = {
  category: Category;
  composition?: { scoreLeader: number };
  editorialTiebreak?: { from: number; to: number; gap: number };
  ranking: { id: number; rank: number; bonus: number; penalty: number; decadePenalty: number; score: number; exposurePenalty?: number }[];
};

function runRecommendation(catalogue: Film[], signals: Signal[], criteria: Criteria, recent: ReadonlySet<number>,
  policy: CandidatePolicy,
  model: TonightAffinityModel,
  rankingPolicy: RankingPolicy,
  preferences: TonightPreferences,
  size: number,
  trace?: Trace,
  experiment?: EditorialExperiment,
  inspectPool?: (pool: { beforeRotation: number; afterRotation: number }) => void,
  exposure?: SelectionExposure,
  diagnosticPriority?: DiagnosticPriority | EditorialTiebreak,
) {
  const editorial = { ...productionEditorialPolicy, ...experiment };
  const traits = buildAffinity(signals, undefined, model !== "current");
  const frequency = model === "rarity" || model === "hybrid" || model === "personal" ? catalogueFrequency(catalogue) : undefined;
  const candidates = catalogue.map((film) => candidateEligibility(film, criteria, policy));
  if (trace) trace.candidates = candidates;
  const eligibleFilms = catalogue.filter((film, index) => !Object.values(candidates[index].causes).some(Boolean));
  // Keep the population used by Pépites to calculate exposure ranks unchanged.
  const exposureRank = criteria.selectionCategory === "gems" ? exposureRanks(catalogue.filter((_, index) =>
    !Object.entries(candidates[index].causes).some(([cause, active]) => cause !== "profile_exclusion" && active))) : undefined;
  const scored = eligibleFilms.map((film) => scoreFilm(film, criteria, traits, model, rankingPolicy, preferences,
    policy.referenceDate, editorial, frequency, exposureRank?.get(film.id)));
  const selectable = scored.filter(({ convincing, categoryAccepted, periodMismatch }) => convincing && categoryAccepted && !periodMismatch);
  const exploration = criteria.selectionCategory === "exploration"
    ? explorationPicker(selectable.map(({ film }) => film), exposure, preferences.repeatedDecadePenalty / affinityWeight) : undefined;
  const references = exploration ? explorationReferences(signals) : undefined;
  const supported = references && new Map(selectable.map(({ film, details }) =>
    [film.id, explorationSupport(details.affinity, references)]));
  const available = scored.filter(({ film }) => !recent.has(film.id));
  let ranked = selectable.filter(({ film }) => !recent.has(film.id));
  inspectPool?.({ beforeRotation: selectable.length, afterRotation: ranked.length });
  if (trace) {
    trace.base = [...available].sort((a, b) => b.score - a.score || a.film.id - b.film.id);
    trace.periodMismatch = new Set(scored.filter(({ periodMismatch }) => periodMismatch).map(({ film }) => film.id));
    trace.categoryMismatch = new Set(scored.filter(({ categoryAccepted }) => !categoryAccepted).map(({ film }) => film.id));
    trace.weak = new Set(scored.filter(({ convincing }) => !convincing).map(({ film }) => film.id));
  }
  const selected: Ranked[] = [];
  const films: Recommendation["films"] = [];
  const categories = ["safe", "gem", "wildcard", "safe", "gem"] as const;
  const classicPeriod = criteria.selectionCategory === "classics" ? editorial.classics.period : "current";
  const olderLimit = classicPeriod === "current" && usesTonightPreferences(rankingPolicy) ? preferences.period?.maxExceptions ?? Infinity : Infinity;
  let olderSelected = 0;
  let previouslyOffered = 0;
  const renewal = rankingPolicy === tonightRanking && !exploration ? exposure : undefined;
  const margin = renewalMargin(preferences.repeatedDecadePenalty);
  const exposureCosts = renewal && new Map(ranked.map(({ film }) => [film.id, exposurePenalty(film.id, renewal, margin)]));
  const compare = (a: { candidate: Ranked; score: number }, b: typeof a) => b.score - a.score || a.candidate.film.id - b.candidate.film.id;
  for (let index = 0; index < size; index++) {
    const category = categories[index % categories.length];
    const ranking = ranked.filter(({ older }) => !older || olderSelected < olderLimit).map((candidate) => {
      const decadePenalty = classicPeriod !== "no-decade" && usesTonightPreferences(rankingPolicy) && candidate.decade !== null &&
        selected.some(({ decade }) => decade === candidate.decade) ? preferences.repeatedDecadePenalty : 0;
      const penalty = diversityPenalty(candidate, selected) * (rankingPolicy === "legacy" ? 1 : 0.2);
      const bonus = rankingPolicy !== "legacy" ? 0 : category === "gem" ? candidate.exploration * 2
        : category === "wildcard" ? -Math.max(0, candidate.affinity) * 0.6 : candidate.affinity;
      return { candidate, penalty: penalty + decadePenalty, decadePenalty, bonus, score: candidate.score - (penalty + decadePenalty) + bonus };
    }).sort(compare);
    const originalLeader = ranking[0]?.candidate.film.id;
    const minimumScore = (ranking[0]?.score ?? 0) - margin;
    const prioritized: (typeof ranking[number] & { exposurePenalty?: number })[] = exposureCosts ? ranking.map((row) => {
      const cost = exposureCosts.get(row.candidate.film.id) ?? 0;
      return { ...row, score: row.score - cost, ...(cost ? { exposurePenalty: cost } : {}) };
    }).sort(compare) : ranking;
    // Combine renewal and composition within one relevance budget measured before exposure.
    let shortlist = exposureCosts ? prioritized.filter((row) =>
      row.score + (row.exposurePenalty ?? 0) >= minimumScore - 1e-9) : prioritized;
    let editorialTiebreak: Step["editorialTiebreak"];
    if (exploration) {
      const id = exploration.choose(ranking.map(({ candidate: { film, details } }) => ({
        id: film.id, preference: details.contributions.country + details.contributions.language + details.contributions.energy,
        avoided: details.avoided?.weight ?? 0,
        affinity: details.affinity.score, supported: Boolean(supported?.get(film.id)),
      })));
      const winner = prioritized.findIndex(({ candidate }) => candidate.film.id === id);
      if (winner > 0) prioritized.unshift(prioritized.splice(winner, 1)[0]);
    } else if (shortlist.length) {
      if (typeof diagnosticPriority === "function") {
        // Leave the admissible pool intact and only reorder comparable scores after exposure.
        const comparable = shortlist.filter(({ score }) => score >= shortlist[0].score - preferences.repeatedDecadePenalty)
          .sort((a, b) => diagnosticPriority(b.candidate.film.id) - diagnosticPriority(a.candidate.film.id) || compare(a, b));
        shortlist = comparable;
      }
      const index = preferences.composition === "balanced" && rankingPolicy === tonightRanking
        ? compositionWinner(shortlist, selected, criteria, preferences.repeatedDecadePenalty) : 0;
      const standard = shortlist[index];
      let chosen = standard;
      if (typeof diagnosticPriority === "object" &&
        (criteria.selectionCategory === "personal" || criteria.selectionCategory === "comedy")) {
        const countries = (film: Film) => [...new Set(film.metadata.countries)].sort().join(",");
        const era = (candidate: Ranked) => candidate.decade === null ? "unknown" : candidate.decade < 1980 ? "older" : "modern";
        const priority = diagnosticPriority.priority;
        for (const other of shortlist) {
          if (Math.abs(other.score - standard.score) > preferences.repeatedDecadePenalty ||
            other.candidate.older !== standard.candidate.older ||
            era(other.candidate) !== era(standard.candidate) ||
            countries(other.candidate.film) !== countries(standard.candidate.film)) continue;
          if (priority(other.candidate.film.id) > priority(chosen.candidate.film.id)) chosen = other;
        }
        if (chosen !== standard) editorialTiebreak = {
          from: standard.candidate.film.id, to: chosen.candidate.film.id, gap: standard.score - chosen.score,
        };
      }
      const winner = prioritized.indexOf(chosen);
      if (winner > 0) prioritized.unshift(prioritized.splice(winner, 1)[0]);
    }
    if (trace && prioritized.length) trace.steps.push({
      category, ...(editorialTiebreak ? { editorialTiebreak } : {}), ...(originalLeader !== undefined && originalLeader !== prioritized[0].candidate.film.id
        ? { composition: { scoreLeader: originalLeader } } : {}), ranking: prioritized.map(({ candidate, ...value }, index) => ({ id: candidate.film.id, rank: index + 1, ...value })),
    });
    const winner = prioritized.shift();
    if (!winner) break;
    const { candidate } = winner;
    ranked = prioritized.map((row) => row.candidate);
    selected.push(candidate);
    olderSelected += Number(candidate.older);
    const { status: _status, dismissed: _dismissed, ...film } = candidate.film;
    void _status;
    void _dismissed;
    const reasons = exploration ? candidate.reasons.filter((reason) =>
      !reason.startsWith("Traits associés à vos appréciations positives :") && !reason.startsWith("Avis TMDB favorables")) :
      [...candidate.reasons];
    if (exploration) {
      const prior = exploration.exposures(film.id);
      previouslyOffered += Number(prior > 0);
      const novelty = prior > 0 ? "Déjà proposé, hors de l’historique récent." : "Jamais proposé dans tes sélections.";
      const why = supported?.get(film.id) ?? `Piste plus libre · ${film.metadata.genres.slice(0, 2).join(" · ")}.`;
      reasons.unshift(`${why} ${novelty}`);
    }
    if (rankingPolicy === "legacy" && category === "gem" && candidate.exploration >= 0.5) reasons.push("Popularité TMDB modérée, favorisée pour la découverte.");
    if (rankingPolicy === "legacy" && category === "wildcard" && selected.length > 1) reasons.push("Proposition choisie aussi pour varier la sélection.");
    if (!reasons.length) reasons.push("Film disponible dans le catalogue et compatible avec les filtres obligatoires.");
    films.push({ ...film, category, reasons, warnings: candidate.warnings });
  }
  if (trace && olderSelected >= olderLimit) {
    const selectedIds = new Set(selected.map(({ film }) => film.id));
    trace.periodLimit = new Set(selectable.filter(({ older, film }) => older && !recent.has(film.id) && !selectedIds.has(film.id))
      .map(({ film }) => film.id));
  }
  const status = films.length ? "ready" : !catalogue.some((film) => film.status !== "seen")
    ? "empty" : selectable.some(({ older }) => !older || olderLimit > 0) ? "exhausted" : "no-match";
  return { films, personalized: selected.some((candidate) => candidate.affinity !== 0), status,
    ...(exploration ? { exploration: { previouslyOffered } } : {}),
  } as const;
}

export function recommend(catalogue: Film[], signals: Signal[], criteria: Criteria, recent: ReadonlySet<number>,
  policy: CandidatePolicy = { referenceDate: todayUtc() }, model: TonightAffinityModel = "current", ranking: RankingPolicy = "relevance",
  preferences: TonightPreferences = tonightDefaults, size = 5, exposure?: SelectionExposure) {
  return runRecommendation(catalogue, signals, criteria, recent, policy, model, ranking, preferences, size, undefined, undefined, undefined, exposure);
}

export function tonightPool(catalogue: Film[], signals: Signal[], criteria: Criteria, recent: ReadonlySet<number>,
  policy: CandidatePolicy, preferences: TonightPreferences = tonightDefaults) {
  let pool = { beforeRotation: 0, afterRotation: 0 };
  runRecommendation(catalogue, signals, criteria, recent, policy, tonightAffinityModel, tonightRanking, preferences, 0,
    undefined, undefined, (counts) => { pool = counts; });
  return pool;
}

export function diagnoseRecommendation(catalogue: Film[], signals: Signal[], criteria: Criteria, recent: ReadonlySet<number>,
  policy: CandidatePolicy = { referenceDate: todayUtc() }, model: TonightAffinityModel = "current", ranking: RankingPolicy = "relevance",
  preferences: TonightPreferences = tonightDefaults, size = 5, experiment?: EditorialExperiment, exposure?: SelectionExposure,
  diagnosticPriority?: DiagnosticPriority | EditorialTiebreak) {
  const trace: Trace = { base: [], weak: new Set(), categoryMismatch: new Set(), periodMismatch: new Set(), periodLimit: new Set(), steps: [], candidates: [] };
  const result = runRecommendation(catalogue, signals, criteria, recent, policy, model, ranking, preferences, size, trace, experiment, undefined, exposure, diagnosticPriority);
  return {
    result, steps: trace.steps,
    exclusions: catalogue.map((film, index) => {
      const { causes, quality } = trace.candidates[index];
      const allCauses = { ...causes, recent: recent.has(film.id), weakEvidence: trace.weak.has(film.id),
        ...(criteria.selectionCategory ? { categoryEvidence: trace.categoryMismatch.has(film.id) } : {}),
        periodMismatch: trace.periodMismatch.has(film.id), periodLimit: trace.periodLimit.has(film.id) };
      return { id: film.id, quality, causes: allCauses, excluded: Object.values(allCauses).some(Boolean) };
    }),
    base: trace.base.map(({ film, score, details, exploration, reasons, warnings }, index) => ({
      id: film.id, rank: index + 1, score, exploration, reasons, warnings, ...details,
      selectedRank: result.films.findIndex(({ id }) => id === film.id) + 1 || null,
    })),
  };
}

/** Descriptive holdout comparison. Held-out films become candidates only inside this evaluation. */
export function evaluateHoldout(catalogue: Film[], signals: Signal[], criteria: Criteria, heldOut: ReadonlySet<number>) {
  const { candidates, training } = holdoutInputs(catalogue, signals, heldOut);
  const result = recommend(candidates, training, criteria, new Set());
  const ranks = new Map(result.films.map(({ id }, index) => [id, index + 1]));
  return signals.filter(({ film }) => heldOut.has(film.id)).map(({ film, ratings }) => ({
    id: film.id, title: film.title, rank: ranks.get(film.id) ?? null, ratings,
  }));
}

export function holdoutInputs(catalogue: Film[], signals: Signal[], heldOut: ReadonlySet<number>) {
  const training = signals.filter(({ film }) => !heldOut.has(film.id));
  const candidates = catalogue.map((film) => heldOut.has(film.id) ? { ...film, status: "unknown" as const } : film);
  return { candidates, training };
}
