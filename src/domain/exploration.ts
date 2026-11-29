import type { Film } from "./recommendation";
import type { SelectionExposure } from "./selection-renewal";
import { decadeOf } from "./tonight-preferences";
import { normalizeTitle } from "./ratings";

export function hasExplorationDetails({ metadata }: Film) {
  return metadata.genres.some((genre) => genre.trim()) && Boolean(metadata.fullSynopsis?.trim() || metadata.synopsis?.trim());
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

export function explorationPicker(films: readonly Film[], history?: SelectionExposure) {
  const traits = new Map(films.map((film) => [film.id, diversityGroups(film)]));
  const order = new Map(films.map(({ id }) => [id, seededOrder(history?.sessionSeed ?? "", id)]));
  const represented = new Map<string, number>();
  const exposures = (id: number) => history?.counts.get(id) ?? 0;
  const diversity = (id: number) => (traits.get(id) ?? []).reduce((sum, group) => {
    // Each known family can contribute one point. Coproductions spread that point across their countries.
    const unique = [...new Set(group)];
    return sum + (unique.length ? unique.reduce((total, trait) => total + 1 / (1 + (represented.get(trait) ?? 0)), 0) / unique.length : 0);
  }, 0);

  return {
    exposures,
    choose(candidates: readonly { id: number; preference: number; avoided: number }[]) {
      const ranked = candidates.map((item) => ({ ...item, diversity: diversity(item.id), exposures: exposures(item.id) }));
      ranked.sort((a, b) => Number(a.exposures > 0) - Number(b.exposures > 0) ||
        a.avoided - b.avoided || b.diversity - a.diversity || b.preference - a.preference ||
        a.exposures - b.exposures || order.get(a.id)! - order.get(b.id)! || a.id - b.id);
      const id = ranked[0]?.id;
      if (id !== undefined) {
        for (const trait of new Set(traits.get(id)?.flat() ?? [])) {
          represented.set(trait, (represented.get(trait) ?? 0) + 1);
        }
      }
      return id;
    },
  };
}
