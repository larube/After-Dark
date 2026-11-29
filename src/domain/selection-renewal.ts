export type SelectionExposure = {
  counts: ReadonlyMap<number, number>;
  saved: ReadonlySet<number>;
  sessionSeed?: string;
};

export const renewalMargin = (decadePenalty: number) => decadePenalty * 1.5;

/** Three exposures without confirmed interest exhaust the budget. */
export function exposurePenalty(movieId: number, history: SelectionExposure, margin: number) {
  const count = history.counts.get(movieId) ?? 0;
  return history.saved.has(movieId) ? 0 : margin * Math.min(1, count / 3);
}
