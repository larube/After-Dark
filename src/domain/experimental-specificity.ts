import { normalizeTitle } from "./ratings";

const formatTags = new Set(["remake", "sequel", "prequel", "reboot", "based on novel or book", "based on comic"]);

/** Experimental multiplier for positive thematic evidence. Negative evidence keeps its original weight. */
export function keywordSpecificity(label: string, support: number, catalogueShare: number, corroborated: boolean) {
  // Format and adaptation tags describe a relationship to another work, rather than its themes.
  if (formatTags.has(normalizeTitle(label))) return 0.25;
  const generic = catalogueShare >= 0.05;
  if (generic || support < 2) return corroborated ? 0.75 : 0.5;
  return 1;
}
