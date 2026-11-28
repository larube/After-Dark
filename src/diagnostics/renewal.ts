import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readSelectionExposure } from "../db/recommendations";
import { diagnoseRecommendation, engineVersion, previousRenewalEngineVersion, tonightAffinityModel, tonightRanking } from "../domain/recommendation";
import type { SelectionExposure } from "../domain/selection-renewal";
import { selectionPreferences } from "../domain/tonight-preferences";
import { criteriaSchema, recentSelectionLimit, selectionSize, type Criteria } from "../shared/recommendation";
import { reportDirectory, withLocalSnapshot } from "./cli";
import { defaultSelectionCriteria, readRecentEntries, readSelectionSnapshot } from "./selection";

type Snapshot = Awaited<ReturnType<typeof readSelectionSnapshot>>;

export function compareRenewal(snapshot: Snapshot, history: readonly number[], exposure: SelectionExposure,
  criteria: Criteria, referenceDate: string) {
  const { catalogue, signals, excludedIds } = snapshot;
  const run = (recent: readonly number[], context?: SelectionExposure) =>
    diagnoseRecommendation(catalogue, signals, criteria, new Set(recent), { referenceDate, excludedIds },
      tonightAffinityModel, tonightRanking, selectionPreferences, selectionSize, undefined, context);
  const simulate = (enabled: boolean) => {
    const counts = new Map(exposure.counts);
    let recent = history;
    const seen = new Set<number>();
    const rounds = Array.from({ length: 10 }, () => {
      const trace = run(recent, enabled ? { counts, saved: exposure.saved } : undefined);
      const base = new Map(trace.base.map((row) => [row.id, row]));
      const films = trace.result.films.map(({ id, title }, i) => {
        const row = base.get(id)!;
        const { ranking } = trace.steps[i];
        const winner = ranking[0];
        const raw = (value: typeof winner) => value.score + (value.exposurePenalty ?? 0);
        return {
          id, title, rank: row.rank, score: row.score, affinity: row.affinity.score,
          exposureCount: counts.get(id) ?? 0, saved: exposure.saved.has(id), repeated: seen.has(id),
          stepLoss: Math.max(...ranking.map(raw)) - raw(winner),
        };
      });
      for (const { id } of films) {
        seen.add(id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      recent = [...films.map(({ id }) => id), ...recent].slice(0, recentSelectionLimit);
      return films;
    });
    const films = rounds.flat();
    const mean = (values: number[]) => values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    return {
      distinct: seen.size, repeated: films.filter((film) => film.repeated).length,
      neverOffered: films.filter(({ exposureCount }) => exposureCount === 0).length,
      incomplete: rounds.filter((round) => round.length < selectionSize).length,
      meanAffinity: mean(films.map(({ affinity }) => affinity)),
      meanScore: mean(films.map(({ score }) => score)),
      meanStepLoss: mean(films.map(({ stepLoss }) => stepLoss)),
      maxStepLoss: films.length ? Math.max(...films.map(({ stepLoss }) => stepLoss)) : null,
      rounds,
    };
  };
  const before = simulate(false);
  const after = simulate(true);
  const changes = after.rounds.map((films, index) => ({
    entered: films.filter(({ id }) => !before.rounds[index].some((film) => film.id === id)),
    left: before.rounds[index].filter(({ id }) => !films.some((film) => film.id === id)),
  }));
  return { format: "selection-renewal-v1", criteria, referenceDate, catalogue: catalogue.length, signals: signals.length,
    baseline: previousRenewalEngineVersion, engine: engineVersion, before, after, changes };
}

export async function writeRenewalAudit(options: { sqlite: string; output: string; date: string; criteria?: unknown }) {
  const date = z.iso.date().parse(options.date);
  const parsed = criteriaSchema.parse(options.criteria ?? defaultSelectionCriteria);
  const criteria = { ...parsed, selectionCategory: parsed.selectionCategory ?? "personal" as const };
  const report = await withLocalSnapshot(options.sqlite, async (db) => compareRenewal(await readSelectionSnapshot(db),
    await readRecentEntries(db), await readSelectionExposure(db), criteria, date));
  const directory = await reportDirectory(options.output, true);
  const write = (name: string, data: string) => writeFile(join(directory, name), data, { flag: "wx", mode: 0o600 });
  const number = (value: number | null) => value?.toFixed(3) ?? "—";
  const titles = (films: typeof report.changes[number]["entered"]) => films.map(({ title, score, affinity, rank }) =>
    `${title.replace(/[|<>\n\r]/g, " ")} (aff. ${number(affinity)}, score ${number(score)}, rang ${rank})`).join(" · ") || "—";
  const {before, after} = report;
  const lines = [
    "# Renouvellement de Sélection", "", `${date} · ${report.catalogue} films · ${report.signals} signaux · ${report.baseline} → ${report.engine}`, "",
    "Chaque bras avance son historique sur le même instantané, hors ligne. « Jamais proposé » tient compte de tout l’historique SQLite. Le rang décrit le classement de base des films scorés après rotation.", "",
    "| Mesure | Avant | Après |", "| --- | ---: | ---: |",
    ...([
      ["Titres distincts", "distinct"], ["Réapparitions depuis le premier tour", "repeated"],
      ["Films jamais proposés", "neverOffered"], ["Sélections incomplètes", "incomplete"],
      ["Affinité moyenne", "meanAffinity"], ["Score de base moyen", "meanScore"],
      ["Écart moyen au meilleur score individuel à l’étape", "meanStepLoss"],
      ["Écart maximal au meilleur score individuel à l’étape", "maxStepLoss"],
    ] as const).map(([label, key]) => `| ${label} | ${number(before[key])} | ${number(after[key])} |`),
    "", "| Tour | Entrants | Sortants |", "| ---: | --- | --- |",
    ...report.changes.map(({ entered, left }, index) => `| ${index + 1} | ${titles(entered)} | ${titles(left)} |`), "",
    "Les écarts par tour peuvent aussi venir des historiques qui divergent. Les scores sont des mesures internes; ils ne mesurent pas l’envie de voir les films.",
  ].join("\n") + "\n";
  await write("selection-renewal.md", lines);
  await write("selection-renewal.json", JSON.stringify(report, null, 2) + "\n");
}
