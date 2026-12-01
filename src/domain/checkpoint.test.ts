import assert from 'node:assert/strict';
import test from 'node:test';
import { buildResumeSlices, sanitizeLoadedCheckpoint } from './checkpoint';
import type { ScanCheckpoint } from './models';

test('buildResumeSlices resumes Linear workers from saved nextCursorHex and skips finished slices', () => {
  const checkpoint: ScanCheckpoint = {
    id: 'cp-1',
    savedAtMillis: 1000,
    startedAtMillis: 500,
    label: 'Puzzle 10',
    targetAddress: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
    startHex: '200',
    endHex: '3ff',
    mode: 'ULTRA',
    strategy: 'LINEAR',
    workerCount: 2,
    source: 'BUNDLED_ARCHIVE',
    keysChecked: 300,
    elapsedMillis: 150,
    visitedBuckets: new Array(100).fill(0),
    visitedBucketsCount: 50,
    workerCheckpoints: [
      {
        workerIndex: 0,
        sliceStartHex: '200',
        sliceEndHex: '2ff',
        // Worker 0 finished its slice completely
        nextCursorHex: '300',
        keysChecked: 256,
      },
      {
        workerIndex: 1,
        sliceStartHex: '300',
        sliceEndHex: '3ff',
        // Worker 1 reached 0x32b, next cursor is 0x32c
        nextCursorHex: '32c',
        keysChecked: 44,
      },
    ],
  };

  const plan = buildResumeSlices(checkpoint);
  assert.equal(plan.alreadyExhausted, false);
  assert.equal(plan.slices.length, 1);
  assert.equal(plan.slices[0].startKey, 0x32cn);
  assert.equal(plan.slices[0].endKey, 0x3ffn);
});

test('sanitizeLoadedCheckpoint validates structure and rejects corrupted objects', () => {
  assert.equal(sanitizeLoadedCheckpoint(null), null);
  assert.equal(sanitizeLoadedCheckpoint({ targetAddress: 'bad', startHex: '20', endHex: '10' }), null);

  const valid = sanitizeLoadedCheckpoint({
    id: 'cp-2',
    savedAtMillis: 2000,
    startedAtMillis: 1000,
    label: 'Random Test',
    targetAddress: '1PWo3JeB9jrGwfHDNpdGK54CRas7fsVzXU',
    startHex: '400000000000000000',
    endHex: '7fffffffffffffffff',
    mode: 'ULTRA',
    strategy: 'RANDOM',
    workerCount: 4,
    source: 'BUNDLED_ACTIVE',
    keysChecked: 120000,
    elapsedMillis: 1500,
    visitedBuckets: [1, ...new Array(99).fill(0)],
    visitedBucketsCount: 1,
    workerCheckpoints: [],
  });

  assert.ok(valid !== null);
  assert.equal(valid!.keysChecked, 120000);
  assert.equal(valid!.visitedBucketsCount, 1);
});

test('buildResumeSlices restores ZERO_OVERLAP logical block indices and permutationSeedHex', () => {
  const checkpoint: ScanCheckpoint = {
    id: 'cp-zero-overlap',
    savedAtMillis: 3000,
    startedAtMillis: 1000,
    label: 'Puzzle 10 Zero-Overlap',
    targetAddress: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
    startHex: '200',
    endHex: '3ff',
    mode: 'ULTRA',
    strategy: 'ZERO_OVERLAP',
    workerCount: 2,
    source: 'BUNDLED_ARCHIVE',
    keysChecked: 256,
    elapsedMillis: 120,
    visitedBuckets: new Array(100).fill(0),
    visitedBucketsCount: 40,
    permutationSeedHex: 'abcdef0123456789',
    workerCheckpoints: [
      {
        workerIndex: 0,
        sliceStartHex: '200',
        sliceEndHex: '3ff',
        nextCursorHex: '2',
        keysChecked: 128,
      },
      {
        workerIndex: 1,
        sliceStartHex: '200',
        sliceEndHex: '3ff',
        nextCursorHex: '3',
        keysChecked: 128,
      },
    ],
  };

  const sanitized = sanitizeLoadedCheckpoint(checkpoint);
  assert.ok(sanitized !== null);
  assert.equal(sanitized!.strategy, 'ZERO_OVERLAP');
  assert.equal(sanitized!.permutationSeedHex, 'abcdef0123456789');

  const plan = buildResumeSlices(sanitized!);
  assert.equal(plan.alreadyExhausted, false);
  assert.equal(plan.slices.length, 2);
  assert.equal(plan.slices[0].logicalBlockStart, 2n);
  assert.equal(plan.slices[0].logicalBlockStep, 2n);
  assert.equal(plan.slices[1].logicalBlockStart, 3n);
  assert.equal(plan.slices[1].logicalBlockStep, 2n);
});
