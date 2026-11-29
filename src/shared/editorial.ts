import { z } from "zod";
import { selectionSize } from "./recommendation";

export const editorialAngles = {
  premise: "Point de départ", atmosphere: "Atmosphère suggérée par le synopsis",
  humor: "Piste d’humour", narrative: "Piste narrative", direction: "Rapprochement de réalisation",
} as const;

export const editorialSuggestionSchema = z.strictObject({
  id: z.number().int().positive(),
  angle: z.enum(Object.keys(editorialAngles) as (keyof typeof editorialAngles)[]),
  excerpt: z.number().int().positive(),
  referenceId: z.number().int().positive().nullable(),
  referenceExcerpt: z.number().int().positive().nullable(),
  uncertainty: z.enum(["limited_evidence", "different_tone", "none"]),
});

export const editorialReplySchema = z.strictObject({
  suggestions: z.array(editorialSuggestionSchema).max(selectionSize),
});
