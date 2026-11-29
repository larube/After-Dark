import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readSelectionExposure } from "../db/recommendations";
import { signalValue } from "../domain/affinity";
import { diagnoseRecommendation, engineVersion, tonightAffinityModel, tonightRanking, type Film } from "../domain/recommendation";
import { normalizeTitle } from "../domain/ratings";
import { decadeOf, selectionPreferences } from "../domain/tonight-preferences";
import { criteriaSchema, selectionSize } from "../shared/recommendation";
import { reportDirectory, withLocalSnapshot } from "./cli";
import { defaultSelectionCriteria, readSelectionSnapshot } from "./selection";

const vocabulary = {
  "Humour noir": ["dark comedy", "black comedy", "humour noir", "comedie noire"],
  Satire: ["satire", "political satire", "social satire", "religious satire", "satirical"],
  "Psychologique (sous-genre explicite)": ["psychological thriller", "psychological horror", "psychological drama", "thriller psychologique", "horreur psychologique"],
  "Indices surréalistes": ["surrealism", "surreal film", "surreal world", "surrealisme"],
  "Structure non linéaire explicite": ["non linear narrative", "recit non lineaire"],
} as const;

export function editorialEvidence(metadata: Film["metadata"]) {
  const tags = [
    ...metadata.keywords.map((tag) => ({ origin: "mots-clés normalisés", tag })),
    ...(metadata.release?.keywords ?? []).map(({ name }) => ({ origin: "mots-clés TMDB de la fiche de sortie", tag: name })),
  ];
  return Object.entries(vocabulary).map(([dimension, labels]) => {
    const aliases = new Set(labels.map(normalizeTitle));
    const evidence = tags.filter(({ tag }) => aliases.has(normalizeTitle(tag)));
    // A mirrored tag is still a single source of editorial evidence.
    return { dimension, value: evidence.length ? "indice présent" : null,
      confidence: evidence.length ? "moyenne" : null, evidence };
  });
}

const seeded = (id: number) => createHash("sha256").update("ad-pr40-v1:" + id).digest("hex");
type Snapshot = Awaited<ReturnType<typeof readSelectionSnapshot>>;
type Exposure = Awaited<ReturnType<typeof readSelectionExposure>>;
type Filters = ReturnType<typeof criteriaSchema.parse>;

export function auditEditorialFeasibility(snapshot: Snapshot, exposure: Exposure, criteria: Filters, date: string) {
  const { catalogue, signals, recent, excludedIds } = snapshot;
  const evidence = new Map(catalogue.map((film) => [film.id, editorialEvidence(film.metadata)]));
  const labelled = (id: number) => evidence.get(id)?.some(({ value }) => value !== null) ?? false;
  const coverage = (films: Film[]) => ({
    total: films.length,
    synopsis: films.filter(({ metadata }) => (metadata.fullSynopsis || metadata.synopsis || "").trim()).length,
    synopsis120: films.filter(({ metadata }) => (metadata.fullSynopsis || metadata.synopsis || "").trim().length >= 120).length,
    genres: films.filter(({ metadata }) => metadata.genres.length).length,
    keywords: films.filter(({ metadata }) => metadata.keywords.length || metadata.release?.keywords?.length).length,
    directors: films.filter(({ metadata }) => metadata.directors.length).length,
    country: films.filter(({ metadata }) => metadata.countries.length).length,
    language: films.filter(({ metadata }) => metadata.language).length,
    reputation: films.filter(({ metadata }) => !!metadata.reputation).length,
    tagged: films.filter(({ id }) => labelled(id)).length,
    dimensions: Object.keys(vocabulary).map((dimension) => ({
      dimension, count: films.filter(({ id }) => evidence.get(id)?.some((cue) => cue.dimension === dimension && cue.value)).length,
    })),
  });
  const appreciations = new Map(signals.flatMap((signal) => {
    const value = signalValue({ ...signal, spontaneous: false, rewatch: false, memorable: false });
    return value === undefined ? [] : [[signal.film.id, value] as const];
  }));
  const rated = catalogue.filter(({ id, dismissed }) => !dismissed && appreciations.has(id));
  const value = (film: Film) => appreciations.get(film.id)!;
  const groups = [
    { group: "Appréciés (signal > 0,65)", films: rated.filter((film) => value(film) > 0.65) },
    { group: "Mitigés (signal de 0 à 0,65)", films: rated.filter((film) => value(film) >= 0 && value(film) <= 0.65) },
    { group: "Signaux négatifs", films: rated.filter((film) => value(film) < 0) },
  ].map(({ group, films }) => {
    const order = [...films].sort((a, b) => seeded(a.id).localeCompare(seeded(b.id)));
    return { group, evaluation: order.filter((_, i) => i % 3 === 0), calibration: order.filter((_, i) => i % 3 !== 0) };
  });
  const evaluationIds = new Set(groups.flatMap(({ evaluation }) => evaluation.map(({ id }) => id)));
  const training = signals.filter(({ film }) => !evaluationIds.has(film.id));
  const policy = { referenceDate: date, excludedIds };
  const run = (films: Film[], profile = signals) => diagnoseRecommendation(films, profile, criteria, recent, policy,
    tonightAffinityModel, tonightRanking, selectionPreferences, selectionSize, undefined, exposure);
  const live = run(catalogue);
  const heldOut = run(catalogue.map((film) => evaluationIds.has(film.id) ? { ...film, status: "unknown" } : film), training);
  const eligible = (trace: typeof live) => new Set(trace.exclusions.filter(({ causes }) =>
    !Object.entries(causes).some(([key, applies]) => key !== "periodLimit" && applies)).map(({ id }) => id));
  const liveEligible = eligible(live);
  const heldEligible = eligible(heldOut);
  const scores = new Map(heldOut.base.map(({ id, rank }) => [id, rank]));
  const heldCauses = new Map(heldOut.exclusions.map(({ id, causes }) => [id, Object.keys(causes).filter((key) => causes[key as keyof typeof causes])]));
  const example = ({ id, title, year, metadata }: Film) => ({
    id, title, year, genres: metadata.genres, countries: metadata.countries,
    evidence: evidence.get(id)?.filter(({ value }) => value !== null),
  });
  const fresh = catalogue.filter(({ id }) => liveEligible.has(id) && !exposure.counts.has(id));
  const rejects = catalogue.filter(({ dismissed }) => dismissed);
  const sample = (films: Film[], limit = 6) => [...films].sort((a, b) => seeded(a.id).localeCompare(seeded(b.id))).slice(0, limit).map(example);
  const strata = groups.map(({ group, calibration, evaluation }) => ({
    group, calibration: coverage(calibration), evaluation: coverage(evaluation),
    baselineAdmissible: evaluation.filter(({ id }) => heldEligible.has(id)).length,
    baselineSelected: evaluation.filter(({ id }) => heldOut.result.films.some((film) => film.id === id)).length,
    cases: evaluation.map((film) => ({ ...example(film), baselineRank: scores.get(film.id) ?? null, exclusions: heldCauses.get(film.id) })),
  }));
  return {
    version: "editorial-feasibility-v1", engine: engineVersion, date, criteria,
    catalogue: coverage(catalogue), strata,
    refusals: coverage(rejects), refusalExamples: [...sample(rejects.filter(({ id }) => labelled(id)), 3), ...sample(rejects.filter(({ id }) => !labelled(id)), 3)],
    unexposed: coverage(fresh), unexposedExamples: [...sample(fresh.filter(({ id }) => labelled(id))), ...sample(fresh.filter(({ id }) => !labelled(id)))],
    baseline: { eligible: coverage(catalogue.filter(({ id }) => liveEligible.has(id))),
      selected: coverage(live.result.films), films: live.result.films.map(example),
      decades: [...new Set(live.result.films.map(({ year }) => decadeOf(year)))],
      countries: [...new Set(live.result.films.flatMap(({ metadata }) => metadata.countries))] },
  };
}

export function editorialFeasibilityMarkdown(report: ReturnType<typeof auditEditorialFeasibility>) {
  const cell = (text: string) => text.replace(/[|<>\r\n]/g, " ");
  const films = (items: typeof report.baseline.films) => items.map(({ title, year, evidence }) =>
    `- ${cell(title)} (${year ?? "année inconnue"}) · ${evidence?.map(({ dimension, evidence: tags }) =>
      `${dimension} [${[...new Set(tags.map(({ tag }) => cell(tag)))].join(", ")}]`).join(" ; ") || "indices inconnus"}`);
  return [
    "# Faisabilité d’un descriptif éditorial · PR40", "", `${report.date} · moteur ${report.engine} · ${report.catalogue.total} films`, "",
    "| Population | Films | Synopsis | ≥120 caractères | Genres | Mots-clés | Réalisateurs | Pays | Langue | Réputation | ≥1 indice |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...([["Catalogue", report.catalogue], ["Admissibles après rotation", report.baseline.eligible], ["Sélection de référence", report.baseline.selected],
      ["Admissibles jamais proposés", report.unexposed], ["Refus explicites", report.refusals]] as const).map(([label, x]) =>
      `| ${label} | ${x.total} | ${x.synopsis} | ${x.synopsis120} | ${x.genres} | ${x.keywords} | ${x.directors} | ${x.country} | ${x.language} | ${x.reputation} | ${x.tagged} |`),
    "", "| Indice explicite | Catalogue | Admissibles | Proposés |",
    "| --- | ---: | ---: | ---: |",
    ...report.catalogue.dimensions.map(({ dimension, count }, i) =>
      `| ${dimension} | ${count} | ${report.baseline.eligible.dimensions[i].count} | ${report.baseline.selected.dimensions[i].count} |`),
    "", "Les mots-clés explicites sont des indices de confiance moyenne. Un synopsis décrit la prémisse, avec une couverture textuelle qui ne mesure pas la justesse du style inféré. Le rythme, la mise en scène et la structure restent inconnus en l’absence d’indice explicite. Les genres, titres de réalisation, pays et langue sont des métadonnées factuelles à la source.", "",
    "| Fiabilité | Ce que la fiche permet d’établir |",
    "| --- | --- |",
    "| Factuel à la source | Année, réalisateur, pays de production, langue, genres déclarés et présence d’un synopsis. Le synopsis peut documenter une prémisse. |",
    "| Indice incertain | Humour noir, satire, sous-genre psychologique et motifs surréalistes quand un mot-clé explicite l’indique. Un même film peut en cumuler plusieurs. |",
    "| Inconnu avec ces données | Rythme, atmosphère vécue, audace de mise en scène, structure en l’absence de mention, absence d’humour, passage d’un genre à un autre. |", "",
    "## Contrôle réservé", "",
    "| Strate | Calibration (indices / total) | Évaluation (indices / total) | Admissibles / retenus par 1.9.0 en évaluation |", "| --- | ---: | ---: | ---: |",
    ...report.strata.map(({ group, calibration, evaluation, baselineAdmissible, baselineSelected }) =>
      `| ${group} | ${calibration.tagged} / ${calibration.total} | ${evaluation.tagged} / ${evaluation.total} | ${baselineAdmissible} / ${baselineSelected} |`),
    "", "Un tiers par strate, trié par hachage fixe des ID. Les votes reconnus servent uniquement à définir les strates; les favoris sont retirés du calcul des étiquettes. Au rejeu, le profil d’apprentissage exclut entièrement les films réservés et leur statut vu est levé dans la copie en mémoire. Les refus explicites, franchises, filtres et l’historique restent appliqués. Le rang JSON est celui des candidats scorés, avant les seuils de pertinence. Un film jamais proposé n’est pas forcément inconnu du spectateur.", "",
    "## Propositions de référence", "", ...films(report.baseline.films), "",
    "## Cas réservés portant un indice", "", ...films(report.strata.flatMap(({ cases }) => cases.filter(({ evidence }) => evidence?.length)).slice(0, 12)), "",
    "## Admissibles jamais proposés, échantillon", "", ...films(report.unexposedExamples), "",
    "## Refus persistants, échantillon", "", ...films(report.refusalExamples), "",
    "## Décision", "",
    "Le contrôle de faisabilité précède tout prototype de classement. Sans exemples négatifs documentés dans les deux lots, il est impossible de tester la discrimination. Le contrôle quantifie la couverture en production et sur des exemples tenus à l’écart. Il ne mesure aucun gain de pertinence éditoriale. Un lot de fiches annotées indépendamment des goûts serait nécessaire pour tester la justesse des traits, avec davantage de contre-exemples réservés avant de refaire le comparatif.", "",
  ].join("\n");
}

export async function writeEditorialFeasibility(options: { sqlite: string; output: string; date: string; criteria?: unknown }) {
  const date = z.iso.date().parse(options.date);
  const input = criteriaSchema.parse(options.criteria ?? defaultSelectionCriteria);
  const criteria = { ...input, selectionCategory: input.selectionCategory ?? "personal" as const };
  const report = await withLocalSnapshot(options.sqlite, async (db) =>
    auditEditorialFeasibility(await readSelectionSnapshot(db), await readSelectionExposure(db), criteria, date));
  const directory = await reportDirectory(options.output, true);
  await writeFile(join(directory, "faisabilite-editoriale.md"), editorialFeasibilityMarkdown(report), { mode: 0o600, flag: "wx" });
  await writeFile(join(directory, "faisabilite-editoriale.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
}
