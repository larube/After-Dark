import { z } from "zod";

export const editorialGenerationLimit = 25;

export const editorialSuggestionSchema = z.strictObject({
  originalTitle: z.string().trim().min(1).max(180),
  year: z.number().int().min(1888).max(2100),
  director: z.string().trim().min(1).max(120).nullable(),
  reason: z.strictObject({
    referenceId: z.number().int().positive().nullable(),
    kind: z.enum(["director", "theme", "genre", "discovery"]),
    trait: z.string().trim().min(1).max(100).nullable(),
  }),
});

export const editorialReplySchema = z.strictObject({
  suggestions: z.array(editorialSuggestionSchema).max(editorialGenerationLimit),
});
