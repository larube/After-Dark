import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readSelectionExposure } from "../db/recommendations";
import { discoveryLabel } from "../domain/discovery-labels";
import { normalizeTitle } from "../domain/ratings";
import { diagnoseRecommendation, engineVersion, tonightAffinityModel, tonightRanking } from "../domain/recommendation";
import type { SelectionExposure } from "../domain/selection-renewal";
import { decadeOf, selectionPreferences } from "../domain/tonight-preferences";
import { editorialCatalogueExclusions, loadEditorialProfile, readEditorialCatalogueIdentities, resolveEditorialReference,
  type LocalEditorialProfile } from "../main/editorial-profile";
import { criteriaSchema, selectionSize, type Criteria } from "../shared/recommendation";
import { z } from "zod";
import { reportDirectory, withLocalSnapshot } from "./cli";
import { defaultSelectionCriteria, readSelectionSnapshot } from "./selection";

type Identity = Awaited<ReturnType<typeof readEditorialCatalogueIdentities>>[number];
type Snapshot = Awaited<ReturnType<typeof readSelectionSnapshot>>;

type Evidence = { title: string; year: number | null; direction: number; traits: string[] };

export function editorialRankingEvidence(profile: LocalEditorialProfile, films: Identity[], learnt: ReadonlySet<number>) {
  const preferences = profile.taste.filmPreferences;
  const keys = (values: string[]) => new Set(values.map(normalizeTitle));
  const rows = films.map((film) => ({
    film, directors: keys(film.metadata.directors), genres: keys(film.metadata.genres),
    keywords: keys(film.metadata.keywords.filter((label) => discoveryLabel({ key: "keyword", label }, true))),
  }));
  const explicit = [
    ...Object.values(preferences.favoritesOrStrongLikes).flat().map((title) => ({ title, direction: 1 })),
    ...preferences.explicitNumericRatings.map((entry) => {
      const [min, max] = "rating" in entry ? [entry.rating, entry.rating] : entry.ratingRange;
      return { title: entry.title, direction: min >= 9 ? 1 : max <= 3 ? -1 : 0 };
    }),
  ];
  const votes = new Map<number, Set<number>>();
  let unresolved = 0;
  for (const { title, direction } of explicit) {
    const film = resolveEditorialReference(title, films);
    if (!film) { unresolved++; continue; }
    const values = votes.get(film.id) ?? new Set<number>();
    values.add(direction);
    votes.set(film.id, values);
  }
  const references = rows.filter(({ film }) => !learnt.has(film.id) && !film.dismissed &&
    votes.get(film.id)?.size === 1 && !votes.get(film.id)?.has(0));
  const enabled = rows.map((row) => [row.film.id, references.flatMap((reference) => {
    if (reference.film.id === row.film.id) return [];
    const directors = [...row.directors].filter((name) => reference.directors.has(name));
    const themes = [...row.keywords].filter((name) => reference.keywords.has(name));
    const genres = [...row.genres].filter((name) => reference.genres.has(name));
    const traits = [...directors.map((name) => `réalisation : ${name}`),
      ...(themes.length && genres.length ? [`thème et genre : ${themes.join(", ")} / ${genres.join(", ")}`] : [])];
    return traits.length ? [{ title: reference.film.title, year: reference.film.year,
      direction: [...votes.get(reference.film.id)!][0], traits }] : [];
  })] as const);
  return { evidence: new Map<number, Evidence[]>(enabled), coverage: {
    entries: explicit.length, unresolved, resolvedFilms: votes.size,
    alreadyLearnt: [...votes.keys()].filter((id) => learnt.has(id)).length, independentReferences: references.length,
  } };
}

export function compareEditorialRanking(snapshot: Snapshot, identities: Identity[], profile: LocalEditorialProfile | undefined,
  criteria: Criteria, date: string, exposure: SelectionExposure) {
  const { catalogue, signals, excludedIds, recent } = snapshot;
  const profileExcludedIds = profile && editorialCatalogueExclusions(profile, identities);
  const { evidence, coverage } = profile ? editorialRankingEvidence(profile, identities, new Set(signals.map(({ film }) => film.id)))
    : { evidence: new Map<number, Evidence[]>(), coverage: null };
  const priority = (id: number) => evidence.get(id)?.reduce((sum, proof) => sum + proof.direction, 0) ?? 0;
  const byId = new Map(catalogue.map((film) => [film.id, film]));
  const diversity = (ids: number[]) => {
    const films = ids.map((id) => byId.get(id)!);
    return {
      genres: new Set(films.flatMap(({ metadata }) => metadata.genres.map(normalizeTitle))).size,
      countries: new Set(films.flatMap(({ metadata }) => metadata.countries)).size,
      decades: new Set(films.flatMap(({ year }) => decadeOf(year) ?? [])).size,
      directors: new Set(films.flatMap(({ metadata }) => metadata.directors.map(normalizeTitle))).size,
    };
  };
  const categories = (["comedy", "personal"] as const).map((category) => {
    const input = { ...criteria, selectionCategory: category };
    const run = (enabled: boolean) => diagnoseRecommendation(catalogue, signals, input, recent,
      { referenceDate: date, excludedIds, profileExcludedIds }, tonightAffinityModel, tonightRanking, selectionPreferences, selectionSize,
      undefined, exposure, enabled && profile ? { priority } : undefined);
    const current = run(false);
    const experimental = run(true);
    const describe = (id: number) => {
      const { title, year } = byId.get(id)!;
      return { id, title, year, priority: priority(id), evidence: evidence.get(id) ?? [] };
    };
    const base = new Map(current.base.map((row) => [row.id, row]));
    const selection = (trace: typeof current) => trace.result.films.map(({ id }) => ({ ...describe(id), baseScore: base.get(id)!.score }));
    const currentIds = current.result.films.map(({ id }) => id);
    const experimentalIds = experimental.result.films.map(({ id }) => id);
    const individualCauses = (causes: typeof current.exclusions[number]["causes"]) =>
      Object.entries(causes).filter(([key, value]) => key !== "periodLimit" && value);
    const eligibility = (trace: typeof current) => trace.exclusions.filter(({ causes }) =>
      !individualCauses(causes).length).map(({ id }) => id);
    const eligible = eligibility(current);
    const moves = experimental.steps.flatMap(({ editorialTiebreak }, index) => editorialTiebreak ?
      [{ position: index + 1, from: describe(editorialTiebreak.from), to: describe(editorialTiebreak.to), gap: editorialTiebreak.gap }] : []);
    return {
      category, current: selection(current), experimental: selection(experimental),
      retained: experimentalIds.filter((id) => currentIds.includes(id)).map(describe),
      added: experimentalIds.filter((id) => !currentIds.includes(id)).map(describe),
      removed: currentIds.filter((id) => !experimentalIds.includes(id)).map(describe),
      moves, eligible: eligible.length, sameEligibility: JSON.stringify(eligible) === JSON.stringify(eligibility(experimental)),
      sameExclusionCauses: JSON.stringify(current.exclusions.map(({ causes }) => individualCauses(causes))) ===
        JSON.stringify(experimental.exclusions.map(({ causes }) => individualCauses(causes))),
      supported: eligible.filter((id) => evidence.get(id)?.length)
        .map((id) => ({ ...describe(id), baseRank: base.get(id)!.rank, baseScore: base.get(id)!.score }))
        .sort((a, b) => a.baseRank - b.baseRank),
      sameScores: JSON.stringify(current.base.map(({ id, score, contributions }) => ({ id, score, contributions }))) ===
        JSON.stringify(experimental.base.map(({ id, score, contributions }) => ({ id, score, contributions }))),
      metadata: {
        genres: eligible.filter((id) => byId.get(id)!.metadata.genres.length).length,
        keywords: eligible.filter((id) => byId.get(id)!.metadata.keywords.length).length,
        directors: eligible.filter((id) => byId.get(id)!.metadata.directors.length).length,
        withEvidence: eligible.filter((id) => evidence.get(id)?.length).length,
      },
      diversity: { current: diversity(currentIds), experimental: diversity(experimentalIds) },
    };
  });
  const fingerprint = createHash("sha256").update(JSON.stringify({
    catalogue, signals, criteria, date, profile, aliases: identities.map(({ id, originalTitle, aliases }) => [id, originalTitle, [...aliases].sort()]),
    excludedIds: [...excludedIds].sort(), recent: [...recent], counts: [...exposure.counts].sort(), saved: [...exposure.saved].sort(),
  })).digest("hex");
  return { version: "editorial-ranking-v1", engineVersion, date, fingerprint, criteria, coverage, categories };
}

type Report = ReturnType<typeof compareEditorialRanking>;

function markdown(report: Report) {
  const escape = (value: string) => value.replace(/[\\|`]/g, "\\$&").replace(/[\r\n]+/g, " ");
  const film = ({ title, year }: { title: string; year: number | null }) => `${escape(title)} (${year ?? "année inconnue"})`;
  const facts = (row: { evidence: Evidence[] }) => row.evidence
    .map(({ title, year, direction, traits }) => `${direction > 0 ? "+" : "−"} ${film({ title, year })} · ${escape(traits.join(" ; "))}`).join(" / ") || "Aucun appui";
  const diversityLabels = { genres: "genres", countries: "pays", decades: "décennies", directors: "réalisateurs" };
  return [
    "# Départage éditorial expérimental", "",
    `Moteur ${report.engineVersion} · date ${report.date} · instantané \`${report.fingerprint}\``, "",
    report.coverage ? `Références JSON résolues : ${report.coverage.resolvedFilms}. Déjà apprises : ${report.coverage.alreadyLearnt}. Références indépendantes retenues : ${report.coverage.independentReferences}. Entrées non résolues : ${report.coverage.unresolved}.` : "Profil absent. Aucun départage.",
    "", "Les deux bras rejouent le catalogue local avec les mêmes exclusions et le même historique. Aucun appel réseau. Les chiffres décrivent un déplacement de classement, sans mesure de satisfaction.", "",
    ...report.categories.flatMap((row) => [
      `## ${row.category === "comedy" ? "Comédie" : "Pour moi"}`, "",
      `Admissibles : ${row.eligible}. Ensemble identique : ${row.sameEligibility ? "oui" : "non"}. Causes d’exclusion identiques : ${row.sameExclusionCauses ? "oui" : "non"}. Scores de base identiques : ${row.sameScores ? "oui" : "non"}.`,
      `Couverture parmi les admissibles : genres ${row.metadata.genres}, mots-clés ${row.metadata.keywords}, réalisateurs ${row.metadata.directors}, appui JSON ${row.metadata.withEvidence}.`, "",
      "| Rang | Actuel (score de base) | Expérimental (score de base) |", "| ---: | --- | --- |",
      ...Array.from({ length: Math.max(row.current.length, row.experimental.length) }, (_, index) => {
        const cell = (entry?: typeof row.current[number]) => entry ? `${film(entry)} · ${entry.baseScore.toFixed(3)}` : "—";
        return `| ${index + 1} | ${cell(row.current[index])} | ${cell(row.experimental[index])} |`;
      }), "",
      `- Conservés : ${row.retained.map(film).join(", ") || "aucun"}.`,
      `- Ajoutés : ${row.added.map(film).join(", ") || "aucun"}.`,
      `- Retirés : ${row.removed.map(film).join(", ") || "aucun"}.`, "",
      `Diversité actuelle → expérimentale : ${(Object.keys(row.diversity.current) as (keyof typeof row.diversity.current)[])
        .map((key) => `${diversityLabels[key]} ${row.diversity.current[key]} → ${row.diversity.experimental[key]}`).join(", ")}.`, "",
      ...row.moves.map(({ position, from, to, gap }) => `- Position ${position} : ${film(to)} devant ${film(from)} (écart local ${gap.toFixed(3)}). ${film(to)} : ${facts(to)}. ${film(from)} : ${facts(from)}.`),
      row.moves.length ? "Les autres déplacements résultent des choix précédents et du calcul ordinaire de la composition." : "Aucun déplacement direct.", "",
      ...row.supported.map((entry) => `- Appui vérifié pour ${film(entry)} (rang de base ${entry.baseRank}, score ${entry.baseScore.toFixed(3)}) : ${facts(entry)}.`),
      "",
    ]),
  ].join("\n");
}

export async function writeEditorialRanking(options: { sqlite: string; output: string; date: string; criteria?: unknown; profileDirectory?: string }) {
  const date = z.iso.date().parse(options.date);
  const criteria = criteriaSchema.parse(options.criteria ?? defaultSelectionCriteria);
  const profile = await loadEditorialProfile(options.profileDirectory ?? dirname(options.sqlite)).catch(() => {
    throw new Error("Profil éditorial illisible ou invalide.");
  });
  const report = await withLocalSnapshot(options.sqlite, async (db) => {
    const snapshot = await readSelectionSnapshot(db);
    return compareEditorialRanking(snapshot, await readEditorialCatalogueIdentities(db, snapshot), profile, criteria, date, await readSelectionExposure(db));
  });
  const output = await reportDirectory(options.output, true);
  for (const [name, content] of [["editorial-ranking.md", markdown(report)], ["editorial-ranking.json", JSON.stringify(report, null, 2) + "\n"]]) {
    await writeFile(join(output, name), content, { flag: "wx", mode: 0o600 });
  }
}
