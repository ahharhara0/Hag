import assert from 'node:assert/strict';
import test from 'node:test';
import {
  choosePermutationBlockSize,
  computeTotalBlocks,
  getPermutedBlockBounds,
  permuteIndex,
} from './feistelPermutation';

test('permuteIndex is a strict bijection with zero duplicates across arbitrary domain sizes', () => {
  const seed = 0x123456789abcdef0n;
  for (const domain of [1n, 2n, 3n, 7n, 16n, 17n, 255n, 512n, 1000n]) {
    const seen = new Set<bigint>();
    for (let i = 0n; i < domain; i++) {
      const out = permuteIndex(i, domain, seed);
      assert.ok(out >= 0n && out < domain, `out of range ${out} for domain ${domain}`);
      assert.ok(!seen.has(out), `duplicate ${out} in domain ${domain}`);
      seen.add(out);
    }
    assert.equal(seen.size, Number(domain));
  }
});

test('different seeds produce distinct block orders over large domains (Puzzle #71 scale)', () => {
  const start = 0x400000000000000000n;
  const end = 0x7fffffffffffffffffn;
  const totalKeys = end - start + 1n;
  const blockSize = choosePermutationBlockSize(totalKeys);
  const totalBlocks = computeTotalBlocks(totalKeys, blockSize);

  const b1 = getPermutedBlockBounds(start, end, blockSize, totalBlocks, 0n, 0xaaaa1111bbbb2222n);
  const b2 = getPermutedBlockBounds(start, end, blockSize, totalBlocks, 0n, 0xcccc3333dddd4444n);

  assert.notEqual(b1.permutedIndex, b2.permutedIndex);
  assert.ok(b1.blockStart >= start && b1.blockEnd <= end);
  assert.ok(b2.blockStart >= start && b2.blockEnd <= end);
});

test('getPermutedBlockBounds covers every key in Puzzle #10 exactly once', () => {
  const start = 0x200n;
  const end = 0x3ffn;
  const totalKeys = end - start + 1n;
  const blockSize = choosePermutationBlockSize(totalKeys);
  const totalBlocks = computeTotalBlocks(totalKeys, blockSize);
  const seed = 0xdeadbeefcafebaben;

  const coveredKeys = new Set<bigint>();
  for (let idx = 0n; idx < totalBlocks; idx++) {
    const bounds = getPermutedBlockBounds(start, end, blockSize, totalBlocks, idx, seed);
    for (let k = bounds.blockStart; k <= bounds.blockEnd; k++) {
      assert.ok(!coveredKeys.has(k), `Duplicate key ${k}`);
      coveredKeys.add(k);
    }
  }
  assert.equal(coveredKeys.size, Number(totalKeys));
});
