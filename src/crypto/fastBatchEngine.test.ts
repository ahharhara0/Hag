import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURVE_ORDER,
  GENERATOR,
  deriveCompressedHash160,
} from './bitcoinAddressCodec';
import {
  BATCH_AFFINE_SIZE,
  BatchAffineCursor,
  FastHash160Scratch,
  randomScalarInRange,
  targetHash160ToWords,
} from './fastBatchEngine';

test('FastHash160Scratch matches @noble/hashes hash160 across boundary scalars', () => {
  const scratch = new FastHash160Scratch();
  const outWords = new Int32Array(5);

  const testKeys = [
    1n,
    2n,
    7n,
    0x202n,
    0x3ffn,
    0xdeadbeefcafebabe1234567890abcdef1234567890abcdef1234567890abcdefn,
    0x400000000000000000n,
    0x7fffffffffffffffffn,
    CURVE_ORDER - 2n,
    CURVE_ORDER - 1n,
  ];

  for (const k of testKeys) {
    const aff = GENERATOR.multiply(k).toAffine();
    scratch.computeHash160Words(aff.x, aff.y, outWords);
    const expectedWords = targetHash160ToWords(deriveCompressedHash160(k));
    assert.deepEqual(Array.from(outWords), Array.from(expectedWords), `Mismatch at key ${k.toString(16)}`);
  }
});

test('BatchAffineCursor matches GENERATOR.multiply(k) across initAt and multiple stepBatch calls', () => {
  const cursor = new BatchAffineCursor(BATCH_AFFINE_SIZE);
  const baseKey = 0x400000000000000100n;
  cursor.initAt(baseKey, BATCH_AFFINE_SIZE);

  // Check initial batch endpoints & middle
  for (const offset of [0, 1, 17, 255, 512, BATCH_AFFINE_SIZE - 1]) {
    const expected = GENERATOR.multiply(baseKey + BigInt(offset)).toAffine();
    assert.equal(cursor.xs[offset], expected.x, `init x mismatch at ${offset}`);
    assert.equal(cursor.ys[offset], expected.y, `init y mismatch at ${offset}`);
  }

  // Step 3 full batches forward and verify exact coordinates
  for (let step = 1; step <= 3; step++) {
    const nextBase = baseKey + BigInt(step * BATCH_AFFINE_SIZE);
    cursor.stepBatch(BATCH_AFFINE_SIZE, nextBase);
    for (const offset of [0, 64, 511, BATCH_AFFINE_SIZE - 1]) {
      const expected = GENERATOR.multiply(nextBase + BigInt(offset)).toAffine();
      assert.equal(cursor.xs[offset], expected.x, `step ${step} x mismatch at ${offset}`);
      assert.equal(cursor.ys[offset], expected.y, `step ${step} y mismatch at ${offset}`);
    }
  }
});

test('BatchAffineCursor handles rare deltaX == 0 fallback cleanly (at key = 1, stride = BATCH_AFFINE_SIZE)', () => {
  // When startKey = 1: slot (N - 1) has key = N, so key + N adds P_{N-1} == S (doubling case deltaX == 0)
  const cursor = new BatchAffineCursor(BATCH_AFFINE_SIZE);
  cursor.initAt(1n, BATCH_AFFINE_SIZE);
  cursor.stepBatch(BATCH_AFFINE_SIZE, 1n + BigInt(BATCH_AFFINE_SIZE));

  for (const offset of [0, 128, BATCH_AFFINE_SIZE - 2, BATCH_AFFINE_SIZE - 1]) {
    const expected = GENERATOR.multiply(1n + BigInt(BATCH_AFFINE_SIZE) + BigInt(offset)).toAffine();
    assert.equal(cursor.xs[offset], expected.x);
    assert.equal(cursor.ys[offset], expected.y);
  }
});

test('randomScalarInRange always returns scalars within [startKey, endKey]', () => {
  const start = 0x400000000000000000n;
  const end = 0x7fffffffffffffffffn;
  for (let i = 0; i < 200; i++) {
    const r = randomScalarInRange(start, end);
    assert.ok(r >= start && r <= end);
  }
  assert.equal(randomScalarInRange(0x200n, 0x200n), 0x200n);
});
