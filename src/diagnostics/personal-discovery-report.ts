import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { posterData } from "../main/posters";
import { localTmdb } from "../main/recommend";
import { readHorrorAcquisition } from "../main/horror-acquisition";
import { criteriaSchema, selectionCategories } from "../shared/recommendation";
import { defaultSelectionCriteria } from "./selection";
import { reportDirectory } from "./cli";
import { comparePersonalDiscovery, defaultExperimentCategories, type DiscoveryExperiment } from "./personal-discovery";
import { prepareDiscoveryBallot, renderDiscoveryBallot, revealDiscoveryBallot } from "./personal-discovery-blind";

const labels = { "fixed-reference": "Référence fixe", affinity: "A · affinité", "network-reference": "Référence réseau", acquisition: "B · acquisition" };
const safe = (text: string) => text.replace(/[|<>\r\n]/g, " ");
const mean = (values: number[]) => values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(2) : "—";
const top = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 8)
    .map(([value, count]) => `${safe(value)} (${count})`).join(", ") || "—";
};
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const save = (file: string, data: string) => writeFile(file, data, { flag: "wx", mode: 0o600 });

export function discoveryExperimentMarkdown(report: DiscoveryExperiment, live: boolean) {
  const facts = report.results[0].facts;
  const summary = report.results.map(({ arm, category, rounds, creditsRestored, restoredDirectorSources }) => {
    const films = rounds.flatMap(({ films }) => films);
    const sum = (key: "pages" | "details" | "newFilms" | "newAdmissible" | "milliseconds" | "creditCalls") => rounds.reduce((total, row) => total + row[key], 0);
    return {
      row: `| ${selectionCategories[category]} | ${labels[arm]} | ${rounds.map((r) => r.admissible).join(", ")} | ${sum("newFilms")} / ${sum("newAdmissible")} | ${new Set(films.map(({ key }) => key)).size} / ${films.filter(({ repeated }) => repeated).length} / ${films.filter(({ neverOffered }) => neverOffered).length} | ${rounds.filter((r) => r.films.length < 10).length} | ${mean(films.map(({ affinity }) => affinity))} / ${mean(films.map(({ score }) => score))} | ${sum("pages")} / ${sum("details")} | ${sum("milliseconds")} |`,
      detail: [
        `### ${selectionCategories[category]} · ${labels[arm]}`,"",
        `Genres : ${top(films.flatMap(({ genres }) => genres))}. Pays de production : ${top(films.flatMap(({ countries }) => countries))}. Décennies : ${top(films.map(({ year }) => year ? String(Math.floor(year / 10) * 10) : "inconnue"))}.`,
        `Indices d’univers : ${top(films.flatMap(({ universes }) => universes))}.`,
        `Crédits vérifiés ${creditsRestored}, sources de réalisateurs ${restoredDirectorSources}, appels de restauration inclus dans le coût ${sum("creditCalls")}.`, "",
        ...rounds.flatMap((r, i) => r.sources ? [
          `- Tour ${i + 1} (${r.connection}) : ${r.sources.map((source) => `${source.kind} p.${source.parameters.page ?? "1"} · ${source.alreadyKnown}/${source.matched} en catalogue au départ · ${source.newAdmissible} nouveaux admissibles`).join(" ; ") || "aucune page"}. `,
          ...(r.promisingUnselected.length ? [`  Mieux classés parmi les acquis admissibles non retenus : ${r.promisingUnselected.map(({ title, rank }) => `${safe(title)} (rang ${rank})`).join(", ")}.`] : []),
        ] : []),
        "",
      ],
    };
  });
  const cases = report.results.filter(({ arm }) => arm === "affinity" || arm === "acquisition").flatMap(({ arm, category, rounds }) => {
    const baseline = report.results.find((other) => other.category === category && other.arm === (arm === "affinity" ? "fixed-reference" : "network-reference"))!;
    const describe = (films: typeof rounds[number]["films"]) => films
      .map(({ title, affinity, commonRank, signals, negative }) => `${safe(title)} (rang ${commonRank}, affinité commune ${affinity.toFixed(2)} ; ${[...signals, ...negative].map(({ label, contribution }) => `${safe(label)} ${contribution >= 0 ? "+" : ""}${contribution.toFixed(2)}`).join(", ") || "aucun trait"})`)
      .join(" · ") || "—";
    return rounds.map(({ films }, index) => {
      const before = baseline.rounds[index].films;
      return `| ${selectionCategories[category]} | ${labels[arm]} | ${index + 1} | ${describe(films.filter(({ key }) => !before.some((film) => film.key === key)))} | ${describe(before.filter(({ key }) => !films.some((film) => film.key === key)))} |`;
    });
  });
  return [
    "# Découverte personnalisée · PR39", "",
    `${report.date} · ${facts.catalogue} films, ${facts.all.count} sources de signaux · ${report.sessions} séances par catégorie · ${live ? "TMDB réel" : "mode hors ligne"}`, "",
    `Films de signal avec réalisateur nommé : ${facts.all.withDirectors}. Avec ID de film : ${facts.all.withTmdbId}. Avec ID de réalisateur : ${facts.all.withDirectorIds}, dont ${facts.positive.withDirectorIds} parmi ${facts.positive.count} signaux positifs. ${facts.all.withGenres} avec genres, ${facts.all.withKeywords} avec mots-clés, ${facts.all.withKeywordIds} avec ID de mot-clé. Sources exploitables : ${facts.sources.directors.length} réalisateurs, ${facts.sources.keywords.length} thèmes. Le profil compte ${facts.negative.count} signaux nets négatifs.`,
    "", "Le cache stocke séparément les noms et les identifiants du générique. Les noms seuls ne donnent aucun identifiant fiable. B vérifie une fiche connue par son titre, son année et son réalisateur et conserve le résultat uniquement pour planifier les requêtes de sa copie. Les appréciations négatives restent dans les deux modèles.",
    "", "A et sa référence n’acquièrent aucun film. B et sa référence utilisent un maximum commun de quatre pages et dix-huit détails par séance, restauration des crédits comprise. Les bras avancent leurs propres historiques. Les affinités et scores affichés sont recalculés avec la formule de production 1.9.0 sur le catalogue du bras. Pour B, les fréquences des traits peuvent évoluer avec le catalogue. Les indices d’univers sont descriptifs et se recoupent.",
    "", "| Catégorie | Bras | Admissibles par tour | Nouveaux / nouveaux admissibles | Distincts / réapparitions / inédits historiques | Incomplètes | Affinité / score moyen 1.9 | Pages / détails | Temps (ms) |",
    "| --- | --- | --- | --- | --- | ---: | --- | --- | ---: |", ...summary.map(({ row }) => row), "",
    "## Concentration et rendement des flux", "", ...summary.flatMap(({ detail }) => detail),
    "Les attributions par flux se recoupent lorsqu’un film apparaît sur plusieurs pages. Les ID non hydratés ne permettent pas de juger les films potentiellement absents du catalogue. Le réseau et la pagination TMDB peuvent changer entre deux exécutions.",
    "", "## Entrants et sortants", "",
    "| Catégorie | Variante | Tour | Entrants | Sortants |", "| --- | --- | ---: | --- | --- |",
    ...cases, "", "Les contributions sont celles du bras qui a proposé le film. Les écarts peuvent aussi venir des historiques indépendants après la première séance.",
    "", "## Décision", "",
    "Verdict qualitatif indéterminé en l’absence de votes. Le questionnaire compare des titres exclusifs de chaque contraste, à effectif équilibré. Les titres communs et les films déjà vus sont traités séparément, et aucun vote ne modifie le profil. La cible exploratoire de trois envies sur dix propositions n’est pas une preuve de performance. La production conserve 1.9.0.",
  ].join("\n") + "\n";
}

export async function writeDiscoveryExperiment(options: { sqlite: string; output: string; date: string; data: string; categories?: string;
  sessions: number; network: boolean; criteria?: unknown; seed: string }) {
  const date = z.iso.date().parse(options.date);
  const categories = options.categories ? z.array(z.enum(Object.keys(selectionCategories) as [keyof typeof selectionCategories, ...(keyof typeof selectionCategories)[]])).min(1)
    .parse(options.categories.split(",")) : [...defaultExperimentCategories];
  const criteria = criteriaSchema.parse(options.criteria ?? defaultSelectionCriteria);
  const directory = await reportDirectory(options.output, true);
  const report = await comparePersonalDiscovery({ snapshot: options.sqlite, date, categories: [...new Set(categories)],
    criteria, sessions: options.sessions, client: options.network ? () => localTmdb(options.data) : undefined,
    profileHorror: await readHorrorAcquisition(options.data) });
  await save(join(directory, "comparatif.json"), json(report));
  await save(join(directory, "comparatif.md"), discoveryExperimentMarkdown(report, options.network));
  const ballot = prepareDiscoveryBallot(report, options.seed);
  await save(join(directory, ".correspondance-privee.json"), json(ballot.manifest));
  await save(join(directory, "questionnaire.html"), await renderDiscoveryBallot(ballot, (path) => posterData(path, options.data, false)));
}

export async function writeDiscoveryVotes(output: string, responses: string) {
  const directory = await reportDirectory(output, true);
  const read = async (file: string): Promise<unknown> => JSON.parse(await readFile(file, "utf8"));
  const result = revealDiscoveryBallot(await read(join(directory, ".correspondance-privee.json")), await read(responses));
  await save(join(directory, "bilan-votes.json"), json(result));
  await save(join(directory, "bilan-votes.md"), ["# Bilan du questionnaire", "", `Diversité ressentie : ${result.diversity}. Répétitions perçues : ${result.repetition}.`, "",
    "| Comparaison | Envie / films non vus | Envie / films inconnus | Peut-être | Non | Déjà vu |", "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...result.results.map(({ source, interested, unseen, unknown, unknownInterested, films }) => `| ${labels[source]} | ${interested} / ${unseen} | ${unknownInterested} / ${unknown} | ${films.filter(({ vote }) => vote === "peut_etre").length} | ${films.filter(({ vote }) => vote === "non").length} | ${films.filter(({ vote }) => vote === "deja_vu").length} |`),
    "", "Résultats exploratoires sur les propositions exclusives du questionnaire.", ""].join("\n"));
}
