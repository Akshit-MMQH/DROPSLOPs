export interface Summary {
  median: number;
  p95: number;
  min: number;
  max: number;
}

/** Percentiles interpolate linearly between the two closest runs, like NumPy and Excel do. */
export function summarize(values: number[]): Summary {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = (fraction: number) => {
    const position = (sorted.length - 1) * fraction;
    const below = sorted[Math.floor(position)]!;
    const above = sorted[Math.ceil(position)]!;
    return Math.round((below + (above - below) * (position % 1)) * 1000) / 1000;
  };
  return { median: percentile(0.5), p95: percentile(0.95), min: sorted[0]!, max: sorted.at(-1)! };
}
