import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeDeviceExportProfile,
  createVirtualSplitPlan,
  estimateFullTxtBytes,
  formatBigIntSlicesAsTxt,
  formatByteEstimate,
  formatSplitRangesAsTxt,
  generateUserSplitRanges,
  getVirtualSliceAt,
  getVirtualSliceWindow,
  parsePartsCountBigInt,
  parseRangeString,
} from './rangeSplitterExport';

test('parses colon-separated Puzzle 71 key range string', () => {
  const parsed = parseRangeString('400000000000000000:7fffffffffffffffff');
  assert.equal(parsed.startHex, '400000000000000000');
  assert.equal(parsed.endHex, '7fffffffffffffffff');
  assert.equal(parsed.startKey, 0x400000000000000000n);
  assert.equal(parsed.endKey, 0x7fffffffffffffffffn);
});

test('parses unlimited BigInt part counts including commas and K/M/B/T suffixes', () => {
  assert.equal(parsePartsCountBigInt('100'), 100n);
  assert.equal(parsePartsCountBigInt('1,000,000,000,000'), 1_000_000_000_000n);
  assert.equal(parsePartsCountBigInt('1T'), 1_000_000_000_000n);
  assert.equal(parsePartsCountBigInt('25b'), 25_000_000_000n);
  assert.equal(parsePartsCountBigInt('1000000000000000'), 1_000_000_000_000_000n);
  assert.throws(() => parsePartsCountBigInt('0'));
  assert.throws(() => parsePartsCountBigInt('-5'));
  assert.throws(() => parsePartsCountBigInt('abc'));
});

test('splits Puzzle 71 range into 100 contiguous non-overlapping parts covering full range', () => {
  const result = generateUserSplitRanges('400000000000000000', '7fffffffffffffffff', 100);

  assert.equal(result.effectiveCount, 100);
  assert.equal(result.clampedBySpan, false);
  assert.equal(result.slices[0].startKey, 0x400000000000000000n);
  assert.equal(result.slices[99].endKey, 0x7fffffffffffffffffn);

  let reconstructedKeys = 0n;
  for (let i = 0; i < result.slices.length; i++) {
    const slice = result.slices[i];
    assert.ok(slice.startKey <= slice.endKey);
    reconstructedKeys += slice.endKey - slice.startKey + 1n;
    if (i > 0) {
      assert.equal(slice.startKey, result.slices[i - 1].endKey + 1n);
    }
  }
  assert.equal(reconstructedKeys, result.totalKeys);
});

test('supports O(1) virtual splitting of Puzzle 71 into 1 trillion (10^12) exact contiguous parts', () => {
  const oneTrillion = 1_000_000_000_000n;
  const plan = createVirtualSplitPlan('400000000000000000', '7fffffffffffffffff', oneTrillion);

  assert.equal(plan.effectiveCount, oneTrillion);
  assert.equal(plan.clampedBySpan, false);

  const first = getVirtualSliceAt(plan, 0n);
  const last = getVirtualSliceAt(plan, oneTrillion - 1n);
  assert.equal(first.startKey, 0x400000000000000000n);
  assert.equal(last.endKey, 0x7fffffffffffffffffn);

  // Verify exact transition across remainder boundary (r - 1 -> r)
  const r = plan.remainder;
  assert.ok(r > 0n);
  const beforeTransition = getVirtualSliceAt(plan, r - 1n);
  const atTransition = getVirtualSliceAt(plan, r);
  assert.equal(beforeTransition.endKey - beforeTransition.startKey + 1n, plan.baseSliceSize + 1n);
  assert.equal(atTransition.endKey - atTransition.startKey + 1n, plan.baseSliceSize);
  assert.equal(atTransition.startKey, beforeTransition.endKey + 1n);

  // Verify window retrieval around 500 billion
  const midStart = 500_000_000_000n;
  const midWindow = getVirtualSliceWindow(plan, midStart, 5);
  assert.equal(midWindow.length, 5);
  for (let i = 1; i < midWindow.length; i++) {
    assert.equal(midWindow[i].startKey, midWindow[i - 1].endKey + 1n);
  }
});

test('clamps requested count to span size when count exceeds total keys', () => {
  const plan = createVirtualSplitPlan('10', '14', 1_000_000_000_000n);
  assert.equal(plan.totalKeys, 5n);
  assert.equal(plan.effectiveCount, 5n);
  assert.equal(plan.clampedBySpan, true);
  const window = getVirtualSliceWindow(plan, 0n, 10);
  assert.equal(formatBigIntSlicesAsTxt(window, 'COLON_ONLY'), '10:10\n11:11\n12:12\n13:13\n14:14');
});

test('enforces conservative export limits on mobile / constrained devices', () => {
  const mobileProfile = computeDeviceExportProfile({
    isMobileViewport: true,
    isCoarsePointer: true,
    deviceMemoryGb: 4,
  });
  const desktopProfile = computeDeviceExportProfile({
    isMobileViewport: false,
    isCoarsePointer: false,
    deviceMemoryGb: 16,
  });

  assert.equal(mobileProfile.isConstrained, true);
  assert.ok(mobileProfile.safeBatchMax < desktopProfile.safeBatchMax);
  assert.equal(mobileProfile.safeBatchMax, 25_000);
  assert.equal(desktopProfile.safeBatchMax, 100_000);

  const plan = createVirtualSplitPlan('400000000000000000', '7fffffffffffffffff', 1_000_000_000_000n);
  const bytes = estimateFullTxtBytes(plan, 'COLON_ONLY');
  assert.ok(formatByteEstimate(bytes).includes('TB'));
});

test('formats split ranges as colon-delimited lines for txt export', () => {
  const result = generateUserSplitRanges('1', 'a', 2);
  const txt = formatSplitRangesAsTxt(result.slices, 'COLON_ONLY');
  assert.equal(txt, '1:5\n6:a');
});
