import { expect, it } from "vitest";
import type { Film, Signal } from "../src/domain/recommendation";
import { editorialSample, validateEditorialSample } from "../src/diagnostics/editorial-validation";
import { metadataSchema } from "../src/shared/recommendation";

const catalogue: Film[] = Array.from({ length: 120 }, (_, i) => ({
  id: i + 1, title: `Film ${i + 1}`, year: 1920 + i,
  status: i < 60 ? "seen" : "unknown", dismissed: i === 61,
  metadata: metadataSchema.parse({ genres: [`genre ${i % 7}`], countries: [i % 2 ? "FR" : "US"],
    ...(i % 5 ? { popularity: i } : {}), synopsis: "Un récit dans une maison inquiétante.",
    keywords: i % 3 ? [] : ["dark comedy"] }),
}));
const signals: Signal[] = catalogue.slice(0, 59).map((film) => ({
  film, ratings: [{ numeric: film.id > 40 ? 7 : film.id > 2 ? 9.5 : 0 }],
  spontaneous: false, memorable: false, rewatch: false,
}));

it("constitue 80 fiches indépendamment de l’ordre SQLite et réserve un lot dans chaque strate", () => {
  const snapshot = { catalogue, signals };
  const { pool, sample } = editorialSample(snapshot);
  expect(pool["Négatifs"]).toBe(2);
  expect(sample).toEqual(editorialSample({ catalogue: [...catalogue].reverse(), signals: [...signals].reverse() }).sample);
  expect(new Set(sample.map(({ film }) => film.id)).size).toBe(80);
  expect(sample.some(({ film }) => film.id === 60 || film.id === 62)).toBe(false);
  expect(new Set(sample.filter(({ partition }) => partition === "réservé").map(({ group }) => group)).size).toBe(4);
});

it("isole les données de goût et ne déduit aucune mise en scène du synopsis", () => {
  const report = validateEditorialSample({ catalogue, signals }, "2026-11-29");
  expect(report.cards).toHaveLength(80);
  for (const card of report.cards) {
    expect(card).not.toHaveProperty("group");
    expect(card).not.toHaveProperty("partition");
    expect(card).not.toHaveProperty("ratings");
    expect(card.annotations.find(({ dimension }) => dimension === "Singularité formelle"))
      .toMatchObject({ value: null, confidence: null, evidence: [], justification: null });
  }
  expect(report.cards.some(({ annotations }) => annotations.some(({ justification }) => justification))).toBe(true);
});
