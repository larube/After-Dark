import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { signalValue } from "../domain/affinity";
import { engineVersion, type Film } from "../domain/recommendation";
import { normalizeTitle } from "../domain/ratings";
import { decadeOf } from "../domain/tonight-preferences";
import { reportDirectory, withLocalSnapshot } from "./cli";
import { editorialEvidence } from "./editorial-feasibility";
import { readSelectionSnapshot } from "./selection";

type Snapshot = Awaited<ReturnType<typeof readSelectionSnapshot>>;
const groups = ["Appréciés", "Mitigés", "Négatifs", "Sans visionnage connu"] as const;
type Group = typeof groups[number];
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function editorialSample(snapshot: Pick<Snapshot, "catalogue" | "signals">) {
  const values = new Map(snapshot.signals.map((signal) => [signal.film.id,
    signalValue({ ...signal, spontaneous: false, memorable: false, rewatch: false })]));
  const knownPopularity = snapshot.catalogue.flatMap(({ metadata }) =>
    metadata.popularity === undefined ? [] : [metadata.popularity]).sort((a, b) => a - b);
  const popularityBand = (film: Film) => {
    const value = film.metadata.popularity;
    if (value === undefined) return "inconnue";
    if (value <= knownPopularity[Math.floor(knownPopularity.length / 3)]) return "basse";
    return value <= knownPopularity[Math.floor(knownPopularity.length * 2 / 3)] ? "médiane" : "haute";
  };
  const buckets = new Map<Group, { film: Film; key: string; traits: string[][] }[]>(groups.map((group) => [group, []]));
  for (const film of snapshot.catalogue) {
    const value = values.get(film.id);
    const group = value === undefined
      ? film.status !== "seen" && !film.dismissed ? "Sans visionnage connu" : undefined
      : value < 0 ? "Négatifs" : value <= 0.65 ? "Mitigés" : "Appréciés";
    if (!group) continue;
    buckets.get(group)!.push({ film, key: digest("editorial-validation-v1:" + film.id), traits: [
      [...new Set(film.metadata.genres.map(normalizeTitle))],
      [...new Set(film.metadata.countries)],
      [String(decadeOf(film.year) ?? "inconnue")], [popularityBand(film)],
    ] });
  }

  const counts = new Map<string, number>();
  const sample: { film: Film; key: string; group: Group; partition: "calibration" | "réservé"; popularityBand: string }[] = [];
  const pool = Object.fromEntries(groups.map((group) => [group, buckets.get(group)!.length]));
  const selected = new Map<Group, number>();
  const cost = ({ traits }: { traits: string[][] }) => traits.reduce((total, axis, i) =>
    total + (axis.length ? axis.reduce((sum, label) => sum + (counts.get(i + ":" + label) ?? 0), 0) / axis.length
      : counts.get(i + ":inconnu") ?? 0), 0);

  while (sample.length < 80 && groups.some((group) => buckets.get(group)!.length)) {
    for (const group of groups) {
      const candidates = buckets.get(group)!;
      if (!candidates.length || sample.length === 80) continue;
      candidates.sort((a, b) => cost(a) - cost(b) || a.key.localeCompare(b.key));
      const { film, key, traits } = candidates.shift()!;
      const i = selected.get(group) ?? 0;
      selected.set(group, i + 1);
      sample.push({ film, key, group, partition: i % 3 === 0 ? "réservé" : "calibration", popularityBand: popularityBand(film) });
      traits.forEach((axis, index) => (axis.length ? axis : ["inconnu"]).forEach((label) => {
        const trait = index + ":" + label;
        counts.set(trait, (counts.get(trait) ?? 0) + 1 / Math.max(1, axis.length));
      }));
    }
  }
  return { pool, sample: sample.sort((a, b) => a.key.localeCompare(b.key)) };
}

export function validateEditorialSample(snapshot: Pick<Snapshot, "catalogue" | "signals">, date: string) {
  const { sample, pool } = editorialSample(snapshot);
  // Annotation input contains no user responses, partition or sample stratum.
  const cards = sample.map(({ film: { id, title, year, metadata } }) => ({
    id, title, year, genres: metadata.genres, countries: metadata.countries,
    directors: metadata.directors, synopsis: (metadata.fullSynopsis || metadata.synopsis || "").trim(),
    keywords: metadata.keywords, releaseKeywords: metadata.release?.keywords?.map(({ name }) => name) ?? [],
    annotations: [
      ...editorialEvidence(metadata).map(({ dimension, value, confidence, evidence }) => ({
        dimension, value, confidence, evidence,
        justification: value ? "Correspondance exacte avec un mot-clé explicite. La saillance dans le film reste à vérifier." : null,
      })),
      ...["Tonalité", "Atmosphère", "Mélange des genres", "Singularité formelle"].map((dimension) => ({
        dimension, value: null, confidence: null, evidence: [], justification: null,
      })),
    ],
  }));
  const rows = sample.map(({ film, group, partition, popularityBand }, index) => ({
    id: film.id, group, partition, popularityBand, enriched: film.metadata.reputation !== undefined,
    cues: cards[index].annotations.filter(({ value }) => value !== null).length,
    synopsis: cards[index].synopsis.length > 0,
  }));
  const summaries = groups.flatMap((group) => (["calibration", "réservé"] as const).map((partition) => {
    const subset = rows.filter((row) => row.group === group && row.partition === partition);
    return { group, partition, total: subset.length, cues: subset.filter(({ cues }) => cues > 0).length,
      synopsis: subset.filter(({ synopsis }) => synopsis).length };
  }));
  const diversity = {
    genres: new Set(cards.flatMap(({ genres }) => genres.map(normalizeTitle))).size,
    countries: new Set(cards.flatMap(({ countries }) => countries)).size,
    decades: new Set(cards.map(({ year }) => decadeOf(year)).filter((decade) => decade !== null)).size,
    popularity: Object.fromEntries(["basse", "médiane", "haute", "inconnue"].map((band) =>
      [band, rows.filter(({ popularityBand }) => popularityBand === band).length])),
  };
  const dimensions = (cards[0]?.annotations ?? []).map(({ dimension }) => ({
    dimension, supported: cards.filter(({ annotations }) => annotations.some((cue) => cue.dimension === dimension && cue.value !== null)).length,
  }));
  return { protocol: "editorial-validation-v1", engine: engineVersion, date, pool, rows, summaries, diversity, dimensions, cards };
}

export async function writeEditorialValidation(options: { sqlite: string; output: string; date: string }) {
  const date = z.iso.date().parse(options.date);
  const report = await withLocalSnapshot(options.sqlite, async (db) => validateEditorialSample(await readSelectionSnapshot(db), date));
  const directory = await reportDirectory(options.output, true);
  const { cards, ...results } = report;
  const write = (name: string, content: string) =>
    writeFile(join(directory, name), content + "\n", { mode: 0o600, flag: "wx" });
  await write("fiches-sans-votes.json", JSON.stringify(cards, null, 2));
  await write("validation-editoriale.json", JSON.stringify(results, null, 2));
  const coverage = (enriched: boolean) => {
    const rows = results.rows.filter((row) => row.enriched === enriched);
    return `${rows.filter(({ cues }) => cues).length}/${rows.length}`;
  };
  await write("validation-editoriale.md", [
    "# Validation éditoriale · PR41", "",
    `${date} · moteur de référence ${report.engine} · ${cards.length} films`, "",
    "| Strate | Lot | Films | Synopsis | Au moins un indice |",
    "| --- | --- | ---: | ---: | ---: |",
    ...results.summaries.map((x) => `| ${x.group} | ${x.partition} | ${x.total} | ${x.synopsis} | ${x.cues} |`), "",
    `Couverture par état de la réputation TMDB, utilisée comme proxy d’enrichissement : ${coverage(true)} avec, ${coverage(false)} sans.`, "",
    `${report.diversity.genres} genres, ${report.diversity.countries} pays, ${report.diversity.decades} décennies. Popularité : ${Object.entries(report.diversity.popularity).map(([label, count]) => `${label} ${count}`).join(", ")}.`, "",
    "| Dimension | Fiches avec source explicite |", "| --- | ---: |",
    ...report.dimensions.map(({ dimension, supported }) => `| ${dimension} | ${supported} |`), "",
    "Les mots-clés apportent une description plus fine que les genres, mais ils alimentent déjà le moteur. Ce relevé des fiches locales ne fournit aucune information éditoriale indépendante. La présence d’un indice ne valide ni sa justesse ni son importance dans le film.", "",
    "Aucune mesure de discrimination des préférences ou de gain de classement. Il manque des annotations indépendantes et des contre-exemples annotés dans le lot réservé. La part de métadonnées manquantes et le faible nombre de signaux négatifs limitent toute interprétation.", "",
    "Une validation ciblée sur des paires de films de mêmes genres permettrait de vérifier si une source explicite apporte une distinction fiable. Un enrichissement massif serait prématuré.",
  ].join("\n"));
}
