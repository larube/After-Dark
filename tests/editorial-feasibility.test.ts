import { expect, it } from "vitest";
import { auditEditorialFeasibility, editorialEvidence } from "../src/diagnostics/editorial-feasibility";
import { metadataSchema, criteriaSchema } from "../src/shared/recommendation";
import type { Film, Signal } from "../src/domain/recommendation";

it("conserve les sources explicites et laisse les dimensions indéterminées quand la preuve manque", () => {
  const metadata = metadataSchema.parse({
    genres: ["Horreur"], synopsis: "Un lieu étrange et oppressant. Personne ne peut en sortir.",
    keywords: ["psychologist", "surrealism"], release: { source: "TMDB", keywords: [{ name: "surrealism" }, { name: "Dark comedy" }] },
  });
  const cues = editorialEvidence(metadata);
  expect(cues.find(({ dimension }) => dimension === "Indices surréalistes")?.evidence).toHaveLength(2);
  expect(cues.find(({ dimension }) => dimension === "Humour noir")).toMatchObject({ value: "indice présent", confidence: "moyenne" });
  expect(cues.find(({ dimension }) => dimension.startsWith("Psychologique"))?.value).toBeNull();
  expect(cues.find(({ dimension }) => dimension.startsWith("Structure"))?.value).toBeNull();
  expect(editorialEvidence(metadataSchema.parse({})).every(({ value, confidence }) => value === null && confidence === null)).toBe(true);
});

it("sépare les votes de calibration et d’évaluation et laisse les refus hors apprentissage éditorial", () => {
  const catalogue: Film[] = [1, 2, 3, 4, 5].map((id) => ({
    id, title: String(id), year: 2001, status: id < 4 ? "seen" : "unknown", dismissed: id === 4,
    metadata: metadataSchema.parse({
      keywords: id === 1 || id === 4 ? ["dark comedy"] : [],
      reputation: { source: "TMDB", average: 8.6, count: 900 },
    }),
  }));
  const signals: Signal[] = catalogue.slice(0, 3).map((film) => ({
    film, ratings: [{ numeric: film.id === 3 ? 1 : 9 }], spontaneous: false, rewatch: false, memorable: false,
  }));
  const input = { catalogue, signals, movies: [], excludedIds: new Set<number>(), recent: new Set<number>(), round: 0 };
  const filters = criteriaSchema.parse({ mood: "surprise", selectionCategory: "personal",
    preferredCountries: [], requiredCountries: [], preferredLanguages: [], requiredLanguages: [] });
  const run = () => auditEditorialFeasibility(input, { counts: new Map(), saved: new Set() }, filters, "2026-11-29");
  const report = run();
  expect(report).toEqual(run());
  expect(report.strata.map(({ calibration, evaluation }) => [calibration.total, evaluation.total])).toEqual([[1, 1], [0, 0], [0, 1]]);
  expect(report.refusals).toMatchObject({ total: 1, tagged: 1 });
  expect(report.baseline.films.map(({ id }) => id)).toEqual([5]);
  expect(catalogue[0].status).toBe("seen");
});
