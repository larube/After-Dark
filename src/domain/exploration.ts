import type { Film, Signal } from "./recommendation";
import { signalValue, uniqueFeatures, type affinityDetails } from "./affinity";
import { discoveryLabel } from "./discovery-labels";
import type { SelectionExposure } from "./selection-renewal";
import { decadeOf } from "./tonight-preferences";
import { normalizeTitle } from "./ratings";

export function hasExplorationDetails({ metadata }: Film) {
  return metadata.genres.some((genre) => genre.trim()) && Boolean(metadata.fullSynopsis?.trim() || metadata.synopsis?.trim());
}

export function explorationReferences(signals: Signal[]) {
  const references = new Map<string, number>();
  for (const signal of signals) {
    const value = signalValue({ ...signal, spontaneous: false, memorable: false, rewatch: false });
    if (signal.film.dismissed || value === undefined || value <= 0.65) continue;
    for (const { id, key } of uniqueFeatures(signal.film.metadata)) {
      if (key === "director" || key === "keyword") references.set(id, (references.get(id) ?? 0) + 1);
    }
  }
  return references;
}

// Exact labels with enough meaning to describe a theme or a subgenre on a card.
const themes = new Map(Object.entries({
  "artificial intelligence": "intelligence artificielle", "black comedy": "humour noir", "coming of age": "récit initiatique",
  dystopia: "dystopie", "folk horror": "horreur folklorique", "found footage": "images retrouvées",
  gangster: "gangsters", "haunted house": "maison hantée", heist: "cambriolage", mafia: "mafia",
  "martial arts": "arts martiaux", "organized crime": "crime organisé", paranoia: "paranoïa",
  "political corruption": "corruption politique", revenge: "vengeance", satire: "satire",
  "serial killer": "tueur en série", "space opera": "opéra spatial", "time travel": "voyage dans le temps",
}));

export function explorationSupport(affinity: ReturnType<typeof affinityDetails>, references: ReturnType<typeof explorationReferences>) {
  const keywordLabel = (match: { key: string; label: string }) => themes.get(normalizeTitle(match.label)) ?? discoveryLabel(match, true);
  const match = affinity.matches.find(({ key, contribution, id }) =>
    contribution > 0.08 && key === "director" && (references.get(id) ?? 0) > 0)
    ?? affinity.matches.find((match) => match.key === "keyword" && match.contribution > 0.08 &&
      (references.get(match.id) ?? 0) >= 2 && keywordLabel(match));
  if (!match) return;
  const count = references.get(match.id)!;
  const films = count === 1 ? "un film que tu as apprécié" : `${count} films que tu as appréciés`;
  return match.key === "director"
    ? `${match.label} a aussi réalisé ${films}.`
    : `Mot-clé « ${keywordLabel(match)} » partagé avec ${films}.`;
}

function diversityGroups(film: Film) {
  const { genres, countries, directors } = film.metadata;
  const decade = decadeOf(film.year);
  return [
    genres.map((genre) => "genre:" + normalizeTitle(genre)),
    countries.map((country) => "country:" + country),
    directors.map((director) => "director:" + normalizeTitle(director)),
    decade === null ? [] : ["decade:" + decade],
  ];
}

function seededOrder(seed: string, id: number) {
  let hash = 2166136261;
  for (const byte of seed + ":" + id) hash = Math.imul(hash ^ byte.charCodeAt(0), 16777619);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export function explorationPicker(films: readonly Film[], history: SelectionExposure | undefined, affinityMargin: number) {
  const traits = new Map(films.map((film) => [film.id, diversityGroups(film)]));
  const order = new Map(films.map(({ id }) => [id, seededOrder(history?.sessionSeed ?? "", id)]));
  const represented = new Map<string, number>();
  let picks = 0;
  const exposures = (id: number) => history?.counts.get(id) ?? 0;
  const diversity = (id: number) => (traits.get(id) ?? []).reduce((sum, group) => {
    // Each known family can contribute one point. Coproductions spread that point across their countries.
    const unique = [...new Set(group)];
    return sum + (unique.length ? unique.reduce((total, trait) => total + 1 / (1 + (represented.get(trait) ?? 0)), 0) / unique.length : 0);
  }, 0);

  return {
    exposures,
    choose(candidates: readonly { id: number; preference: number; avoided: number; affinity: number; supported: boolean }[]) {
      const available = candidates.some(({ id }) => !exposures(id)) ? candidates.filter(({ id }) => !exposures(id)) : candidates;
      if (!available.length) return;
      const leastAvoided = Math.min(...available.map(({ avoided }) => avoided));
      const pool = available.filter(({ avoided }) => avoided === leastAvoided);
      const supported = pool.filter((item) => item.supported);
      // Make room for up to three less directly supported films, provided they remain comparable.
      const best = Math.max(...pool.map(({ affinity }) => affinity));
      const bold = picks >= 7 ? pool.filter((item) => !item.supported && item.affinity >= best - affinityMargin) : [];
      const lane = bold.length ? bold : supported.length ? supported : pool;
      const leader = Math.max(...lane.map(({ affinity }) => affinity));
      const ranked = lane.filter(({ affinity }) => affinity >= leader - affinityMargin)
        .map((item) => ({ ...item, diversity: diversity(item.id), exposures: exposures(item.id) }));
      ranked.sort((a, b) => b.preference - a.preference || b.diversity - a.diversity || b.affinity - a.affinity ||
        a.exposures - b.exposures || order.get(a.id)! - order.get(b.id)! || a.id - b.id);
      const id = ranked[0]?.id;
      if (id !== undefined) {
        picks++;
        for (const trait of new Set(traits.get(id)?.flat() ?? [])) {
          represented.set(trait, (represented.get(trait) ?? 0) + 1);
        }
      }
      return id;
    },
  };
}
