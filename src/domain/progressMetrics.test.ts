import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBigIntProgressFraction,
  computeKeyspaceBucketRange,
  computeNormalizedPosition,
  formatExactProgressPercent,
  formatThroughput,
} from './progressMetrics';

test('computes exact BigInt progress fraction and percent formatting for small and 71-bit ranges', () => {
  assert.equal(computeBigIntProgressFraction(0n, 512n), 0);
  assert.equal(computeBigIntProgressFraction(256n, 512n), 0.5);
  assert.equal(computeBigIntProgressFraction(512n, 512n), 1);

  assert.equal(formatExactProgressPercent(256n, 512n), '50.00%');
  assert.equal(formatExactProgressPercent(512n, 512n), '100.00%');

  const p71Span = 0x7fffffffffffffffffn - 0x400000000000000000n + 1n;
  assert.equal(formatExactProgressPercent(150_000n, p71Span), '< 0.0001%');
});

test('maps scalar positions accurately to [0, 1] and 100 keyspace buckets', () => {
  const start = 0x400000000000000000n;
  const end = 0x7fffffffffffffffffn;
  const mid = 0x600000000000000000n;

  assert.equal(computeNormalizedPosition(start, start, end), 0);
  assert.equal(computeNormalizedPosition(end, start, end), 1);
  assert.ok(Math.abs(computeNormalizedPosition(mid, start, end) - 0.5) < 0.01);

  assert.deepEqual(computeKeyspaceBucketRange(start, start, start, end, 100), [0, 0]);
  assert.deepEqual(computeKeyspaceBucketRange(end, end, start, end, 100), [99, 99]);
  assert.deepEqual(computeKeyspaceBucketRange(mid, mid, start, end, 100), [50, 50]);
});

test('formats throughput accurately in keys/s, K/s, and M/s', () => {
  assert.equal(formatThroughput(0), '0 keys/s');
  assert.equal(formatThroughput(842), '842 keys/s');
  assert.equal(formatThroughput(12_540), '12.5 K/s');
  assert.equal(formatThroughput(4_850_000), '4.85 M/s');
  assert.equal(formatThroughput(24_120_000), '24.12 M/s');
});

