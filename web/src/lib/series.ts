export interface TimePoint {
  t: number;
  [key: string]: number | null;
}

/**
 * Bucket-average aggregation for charts. Nulls stay null (no fabricated zero),
 * and each bucket's timestamp is the latest real sample in that bucket.
 */
export function downsampleSeries(
  points: ReadonlyArray<Record<string, number | null>>,
  keys: readonly string[],
  maxPoints = 360,
): TimePoint[] {
  if (points.length === 0) return [];
  const valid = points
    .filter((point) => typeof point.t === 'number' && Number.isFinite(point.t))
    .sort((a, b) => (a.t as number) - (b.t as number));
  if (valid.length <= maxPoints) {
    return valid.map((point) => ({ ...point } as TimePoint));
  }
  const bucketSize = Math.ceil(valid.length / maxPoints);
  const result: TimePoint[] = [];
  for (let index = 0; index < valid.length; index += bucketSize) {
    const bucket = valid.slice(index, index + bucketSize);
    const output: TimePoint = { t: bucket[bucket.length - 1].t as number };
    for (const key of keys) {
      const values = bucket
        .map((point) => point[key])
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      output[key] = values.length
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null;
    }
    result.push(output);
  }
  return result;
}

export function seriesFromSamples(
  samples: ReadonlyArray<{ t: string; v: number | null }>,
): Array<{ t: number; v: number | null }> {
  return samples
    .map((sample) => ({ t: Date.parse(sample.t), v: sample.v }))
    .filter((sample) => Number.isFinite(sample.t));
}

export function networkSeriesFromSamples(
  samples: ReadonlyArray<{ t: string; rx: number | null; tx: number | null }>,
): Array<{ t: number; rx: number | null; tx: number | null }> {
  return samples
    .map((sample) => ({ t: Date.parse(sample.t), rx: sample.rx, tx: sample.tx }))
    .filter((sample) => Number.isFinite(sample.t));
}

/** Merge per-node samples into one chart series, bucketed to 10 s. */
export function mergeNodeSamples(
  seriesByNode: Record<string, ReadonlyArray<TimePoint>>,
): TimePoint[] {
  const buckets = new Map<number, TimePoint>();
  for (const [nodeId, samples] of Object.entries(seriesByNode)) {
    for (const sample of samples) {
      const bucket = Math.round(sample.t / 10_000) * 10_000;
      const point = buckets.get(bucket) ?? { t: bucket };
      point[nodeId] = sample.v;
      buckets.set(bucket, point);
    }
  }
  return [...buckets.values()].sort((a, b) => a.t - b.t);
}

/** Merge network rx/tx per node into prefixed keys. */
export function mergeNetworkSamples(
  seriesByNode: Record<string, ReadonlyArray<TimePoint>>,
): TimePoint[] {
  const buckets = new Map<number, TimePoint>();
  for (const [nodeId, samples] of Object.entries(seriesByNode)) {
    for (const sample of samples) {
      const bucket = Math.round(sample.t / 10_000) * 10_000;
      const point = buckets.get(bucket) ?? { t: bucket };
      point[`${nodeId}-rx`] = sample.rx;
      point[`${nodeId}-tx`] = sample.tx;
      buckets.set(bucket, point);
    }
  }
  return [...buckets.values()].sort((a, b) => a.t - b.t);
}
