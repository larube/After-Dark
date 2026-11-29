import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readSelectionExposure } from "../db/recommendations";
import { catalogueFrequency, rarityWeight, signalValue, uniqueFeatures } from "../domain/affinity";
import { diagnoseRecommendation, engineVersion, holdoutInputs, tonightAffinityModel, tonightRanking, type Film, type Signal } from "../domain/recommendation";
import { exposurePenalty, renewalMargin, type SelectionExposure } from "../domain/selection-renewal";
import { decadeOf, selectionPreferences } from "../domain/tonight-preferences";
import { criteriaSchema, recentSelectionLimit, selectionSize, type Criteria } from "../shared/recommendation";
import { reportDirectory, withLocalSnapshot } from "./cli";
import { defaultSelectionCriteria, readRecentEntries, readSelectionSnapshot } from "./selection";

const appreciation = (signal: Signal) => signalValue({ ...signal, spontaneous: false, memorable: false, rewatch: false });
const group = (value: number) => value > 0.65 ? "apprecie" : value < 0 ? "negatif" : "mitige";

export function reserveConvergenceFilms(signals: Signal[]) {
  return ["apprecie", "mitige", "negatif"].flatMap((label) => signals.flatMap((signal) => {
    const value = appreciation(signal);
    if (value === undefined || signal.film.dismissed || group(value) !== label) return [];
    const key = createHash("sha256").update("ad-pr44-v1:" + signal.film.id).digest("hex");
    return [{ id: signal.film.id, group: label, key }];
  }).sort((a, b) => a.key.localeCompare(b.key)).filter((_, index) => index % 3 === 0));
}

export function convergenceEvidence(catalogue: Film[], signals: Signal[]) {
  const frequency = catalogueFrequency(catalogue);
  const sources = new Map<string, { id: number; value: number }[]>();
  for (const signal of [...signals].sort((a, b) => a.film.id - b.film.id)) {
    const value = appreciation(signal);
    if (value === undefined || signal.film.dismissed || (value <= 0.65 && value >= 0)) continue;
    for (const trait of uniqueFeatures(signal.film.metadata)) {
      const entries = sources.get(trait.id) ?? [];
      entries.push({ id: signal.film.id, value });
      sources.set(trait.id, entries);
    }
  }
  return new Map(catalogue.map((film) => {
    type Match = { id: number; family: string; trait: string; strength: number };
    const positive = new Map<string, Match>();
    let contrary: Match | undefined;
    for (const trait of uniqueFeatures(film.metadata)) {
      // Geography is controlled by the common composition policy, not a distinct taste witness.
      if (trait.key === "country") continue;
      const weight = rarityWeight(frequency.total, frequency.counts.get(trait.id) ?? 0);
      for (const { id, value } of sources.get(trait.id) ?? []) {
        if (id === film.id || weight <= 0) continue;
        const match = { id, family: trait.key, trait: trait.label, strength: Math.abs(value) * weight };
        if (value < 0) {
          if (!contrary || match.strength > contrary.strength) contrary = match;
        } else {
          const key = id + ":" + trait.key;
          if (match.strength > (positive.get(key)?.strength ?? 0)) positive.set(key, match);
        }
      }
    }
    const matches = [...positive.values()].sort((a, b) => b.strength - a.strength);
    let pair: [Match, Match] | undefined;
    // A first feasible pair in decreasing order maximizes the weaker link.
    for (const [index, second] of matches.entries()) {
      const first = matches.slice(0, index).find((match) => match.id !== second.id && match.family !== second.family);
      if (first) {
        pair = [first, second];
        break;
      }
    }
    const support = pair?.[1].strength ?? 0;
    return [film.id, { pair, contrary, support, priority: pair ? support - (contrary?.strength ?? 0) : 0 }] as const;
  }));
}

type Snapshot = Awaited<ReturnType<typeof readSelectionSnapshot>>;
type Trace = ReturnType<typeof diagnoseRecommendation>;
const admissible = (trace: Trace) => new Set(trace.exclusions.filter(({ causes }) =>
  !Object.entries(causes).some(([key, applies]) => key !== "periodLimit" && applies)).map(({ id }) => id));

export function compareConvergence(snapshot: Snapshot, exposure: SelectionExposure, history: number[], criteria: Criteria, date: string) {
  const { catalogue, signals, recent, excludedIds } = snapshot;
  const policy = { referenceDate: date, excludedIds };
  const run = (films: Film[], training: Signal[], rotation: ReadonlySet<number>, history: SelectionExposure, priority?: (id: number) => number) =>
    diagnoseRecommendation(films, training, criteria, rotation, policy, tonightAffinityModel, tonightRanking,
      selectionPreferences, selectionSize, undefined, history, priority);
  const evidence = convergenceEvidence(catalogue, signals);
  const titles = new Map(catalogue.map(({ id, title }) => [id, title]));
  const priority = (id: number) => evidence.get(id)?.priority ?? 0;
  const matched = new Set<number>();
  const counts = new Map(exposure.counts);
  let rotation = recent;
  let entries = history;
  const summarize = (trace: Trace, offered: Set<number>) => {
    const eligible = admissible(trace);
    const rows = new Map(trace.base.map((row) => [row.id, row]));
    const films = trace.result.films.map(({ id, title, year, metadata }) => {
      const { rank, score, affinity } = rows.get(id)!;
      const link = evidence.get(id);
      return { id, title, year, genres: metadata.genres, countries: metadata.countries, rank, score, affinity: affinity.score,
        firstExposure: !exposure.counts.has(id) && !offered.has(id), repeatedInSeries: offered.has(id),
        convergence: link && { ...link, pair: link.pair?.map((match) => ({ ...match, title: titles.get(match.id) })),
          contrary: link.contrary && { ...link.contrary, title: titles.get(link.contrary.id) } },
      };
    });
    films.forEach(({ id }) => offered.add(id));
    return { films, eligible: eligible.size, withPair: [...eligible].filter((id) => evidence.get(id)?.pair).length,
      genres: new Set(films.flatMap(({ genres }) => genres)).size,
      countries: new Set(films.flatMap(({ countries }) => countries)).size,
      decades: new Set(films.map(({ year }) => decadeOf(year)).filter((decade) => decade !== null)).size };
  };
  const offered = { reference: new Set<number>(), experiment: new Set<number>() };
  const rounds = Array.from({ length: 6 }, () => {
    const history = { counts, saved: exposure.saved };
    const reference = summarize(run(catalogue, signals, rotation, history), offered.reference);
    const experiment = summarize(run(catalogue, signals, rotation, history, priority), offered.experiment);
    const entered = experiment.films.filter(({ id }) => !reference.films.some((film) => film.id === id));
    const exited = reference.films.filter(({ id }) => !experiment.films.some((film) => film.id === id));
    const newlyExposed = (films: typeof entered) => films.filter(({ id, firstExposure }) => firstExposure && !matched.has(id)).length;
    const first = { reference: newlyExposed(reference.films), experiment: newlyExposed(experiment.films) };
    // The reference trajectory supplies identical inputs to both arms at each round.
    reference.films.forEach(({ id }) => {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      matched.add(id);
    });
    entries = [...reference.films.map(({ id }) => id), ...entries].slice(0, recentSelectionLimit);
    rotation = new Set(entries);
    return { reference, experiment, entered, exited, first };
  });

  const reserved = reserveConvergenceFilms(signals);
  const reservedIds = new Set(reserved.map(({ id }) => id));
  const { candidates, training } = holdoutInputs(catalogue, signals, reservedIds);
  const validationExposure = { counts: exposure.counts, saved: new Set([...exposure.saved].filter((id) => !reservedIds.has(id))) };
  const heldEvidence = convergenceEvidence(candidates, training);
  const heldPriority = (id: number) => heldEvidence.get(id)?.priority ?? 0;
  const reference = run(candidates, training, recent, validationExposure);
  const experiment = run(candidates, training, recent, validationExposure, heldPriority);
  const eligible = admissible(reference);
  const rows = new Map(reference.base.map((row) => [row.id, row]));
  const exclusions = new Map(reference.exclusions.map(({ id, causes }) =>
    [id, Object.entries(causes).filter(([, applies]) => applies).map(([cause]) => cause)]));
  const experimentalRanks = new Map(experiment.result.films.map(({ id }, index) => [id, index + 1]));
  const cases = reserved.map(({ id, group }) => ({
    id, group, title: titles.get(id), eligible: eligible.has(id), hasPair: Boolean(heldEvidence.get(id)?.pair),
    score: rows.has(id) ? rows.get(id)!.score - exposurePenalty(id, validationExposure, renewalMargin(selectionPreferences.repeatedDecadePenalty)) : undefined,
    priority: heldPriority(id), referenceRank: rows.get(id)?.selectedRank ?? null,
    experimentRank: experimentalRanks.get(id) ?? null, exclusions: exclusions.get(id),
  }));
  const comparison = { pairs: 0, changed: 0, reference: 0, experiment: 0, improvements: 0, regressions: 0 };
  for (const better of cases.filter(({ eligible, group }) => eligible && group === "apprecie")) {
    for (const worse of cases.filter(({ eligible, group }) => eligible && group !== "apprecie")) {
      const difference = better.score! - worse.score!;
      if (Math.abs(difference) > selectionPreferences.repeatedDecadePenalty) continue;
      const base = difference || worse.id - better.id;
      const experimental = better.priority - worse.priority || base;
      comparison.pairs++;
      comparison.reference += Number(base > 0);
      comparison.experiment += Number(experimental > 0);
      comparison.changed += Number(Math.sign(base) !== Math.sign(experimental));
      comparison.improvements += Number(base < 0 && experimental > 0);
      comparison.regressions += Number(base > 0 && experimental < 0);
    }
  }
  return { engineVersion, date, criteria, catalogue: catalogue.length, signals: signals.length,
    refusals: catalogue.filter(({ dismissed }) => dismissed).length, rounds,
    validation: { training: training.length, eligible: eligible.size, cases, comparison } };
}

export async function writeConvergenceAudit(options: { sqlite: string; output: string; date: string; criteria?: unknown }) {
  const date = z.iso.date().parse(options.date);
  const parsed = criteriaSchema.parse(options.criteria ?? defaultSelectionCriteria);
  const criteria = { ...parsed, selectionCategory: parsed.selectionCategory ?? "personal" as const };
  const report = await withLocalSnapshot(options.sqlite, async (db) => compareConvergence(await readSelectionSnapshot(db),
    await readSelectionExposure(db), await readRecentEntries(db), criteria, date));
  const directory = await reportDirectory(options.output, true);
  await writeFile(join(directory, "convergence-privee.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
