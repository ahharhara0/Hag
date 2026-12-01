export const KEYSPACE_MAP_BUCKETS = 100;

/**
 * Computes an exact [0, 1] fraction using BigInt fixed-point scaling,
 * safe for arbitrary 256-bit ranges without Number overflow.
 */
export function computeBigIntProgressFraction(checked: bigint, total: bigint): number {
  if (total <= 0n || checked <= 0n) return 0;
  if (checked >= total) return 1;
  const scaled = (checked * 1_000_000n) / total;
  return Math.max(0, Math.min(1, Number(scaled) / 1_000_000));
}

/**
 * Formats exact percentage progress cleanly for both small ranges (e.g. "48.25%")
 * and massive ranges (e.g. "0.0001%" or "< 0.0001%").
 */
export function formatExactProgressPercent(checked: bigint, total: bigint): string {
  if (total <= 0n || checked <= 0n) return '0.00%';
  if (checked >= total) return '100.00%';

  // Scale to basis-millionths of a percent: 100.000000% = 100_000_000n
  const scaled = (checked * 100_000_000n) / total;
  if (scaled === 0n) {
    return '< 0.0001%';
  }
  if (scaled < 10_000n) {
    // < 0.01% -> show 4 decimal places
    const whole = scaled / 1_000_000n;
    const frac = (scaled % 1_000_000n) / 100n;
    return `${whole.toString()}.${frac.toString().padStart(4, '0')}%`;
  }
  const hundredths = scaled / 10_000n;
  const whole = hundredths / 100n;
  const frac = hundredths % 100n;
  return `${whole.toString()}.${frac.toString().padStart(2, '0')}%`;
}

/**
 * Normalizes a scalar key inside [startKey, endKey] to [0, 1] using BigInt scaling.
 */
export function computeNormalizedPosition(
  key: bigint,
  startKey: bigint,
  endKey: bigint
): number {
  if (endKey <= startKey) return 0;
  if (key <= startKey) return 0;
  if (key >= endKey) return 1;
  const span = endKey - startKey;
  const offset = key - startKey;
  const scaled = (offset * 10_000n) / span;
  return Math.max(0, Math.min(1, Number(scaled) / 10_000));
}

/**
 * Maps an inclusive key range [fromKey, toKey] inside [startKey, endKey]
 * to inclusive bucket indices [startBucket, endBucket] in [0, bucketCount - 1].
 */
export function computeKeyspaceBucketRange(
  fromKey: bigint,
  toKey: bigint,
  startKey: bigint,
  endKey: bigint,
  bucketCount = KEYSPACE_MAP_BUCKETS
): [number, number] {
  if (bucketCount <= 1 || endKey <= startKey) return [0, 0];

  const lo = fromKey < toKey ? fromKey : toKey;
  const hi = fromKey < toKey ? toKey : fromKey;

  const clampedLo = lo < startKey ? startKey : lo > endKey ? endKey : lo;
  const clampedHi = hi < startKey ? startKey : hi > endKey ? endKey : hi;

  const span = endKey - startKey + 1n;
  const bCount = BigInt(bucketCount);

  let b0 = Number(((clampedLo - startKey) * bCount) / span);
  let b1 = Number(((clampedHi - startKey) * bCount) / span);

  if (b0 < 0) b0 = 0;
  if (b0 >= bucketCount) b0 = bucketCount - 1;
  if (b1 < b0) b1 = b0;
  if (b1 >= bucketCount) b1 = bucketCount - 1;

  return [b0, b1];
}

/**
 * Formats key scanning rate cleanly across K/s and M/s ranges.
 */
export function formatThroughput(keysPerSecond: number): string {
  const safe = Number.isFinite(keysPerSecond) && keysPerSecond > 0 ? keysPerSecond : 0;
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2)} M/s`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)} K/s`;
  }
  return `${Math.round(safe).toLocaleString()} keys/s`;
}
