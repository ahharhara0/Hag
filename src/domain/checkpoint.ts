import {
  choosePermutationBlockSize,
  computeTotalBlocks,
} from '../crypto/feistelPermutation';
import type { KeyRangeSlice, ScanCheckpoint } from './models';
import { KEYSPACE_MAP_BUCKETS } from './progressMetrics';
import { parseHexScalar } from './validation';

export interface ResumedSlicePlan {
  slices: KeyRangeSlice[];
  alreadyExhausted: boolean;
}

/**
 * Reconstructs remaining key slices when resuming a saved ScanCheckpoint.
 * - For LINEAR mode: each worker resumes directly from its saved `nextCursorHex`
 *   up to its original `sliceEndHex`, skipping any already-completed slices.
 * - For ZERO_OVERLAP mode: each worker resumes from its saved logical block index
 *   (`nextCursorHex`) with stride `workerCount` so 0% blocks are repeated.
 * - For RANDOM mode: all workers resume sampling [startKey, endKey] in parallel.
 */
export function buildResumeSlices(checkpoint: ScanCheckpoint): ResumedSlicePlan {
  const startKey = parseHexScalar(checkpoint.startHex);
  const endKey = parseHexScalar(checkpoint.endHex);

  if (checkpoint.strategy === 'RANDOM') {
    const count = Math.max(1, checkpoint.workerCount);
    const slices: KeyRangeSlice[] = Array.from({ length: count }, (_, workerIndex) => ({
      workerIndex,
      startKey,
      endKey,
    }));
    return { slices, alreadyExhausted: false };
  }

  if (checkpoint.strategy === 'ZERO_OVERLAP') {
    const totalKeys = endKey - startKey + 1n;
    const blockSize = choosePermutationBlockSize(totalKeys);
    const totalBlocks = computeTotalBlocks(totalKeys, blockSize);
    const stride = BigInt(Math.max(1, checkpoint.workerCheckpoints.length || checkpoint.workerCount));
    const remaining: KeyRangeSlice[] = [];

    for (const wc of checkpoint.workerCheckpoints) {
      const nextBlock = BigInt(`0x${wc.nextCursorHex}`);
      if (nextBlock < totalBlocks) {
        remaining.push({
          workerIndex: remaining.length,
          startKey,
          endKey,
          logicalBlockStart: nextBlock,
          logicalBlockStep: stride,
        });
      }
    }

    return {
      slices: remaining,
      alreadyExhausted: remaining.length === 0,
    };
  }

  const remaining: KeyRangeSlice[] = [];
  for (const wc of checkpoint.workerCheckpoints) {
    const sliceEnd = BigInt(`0x${wc.sliceEndHex}`);
    const nextCursor = BigInt(`0x${wc.nextCursorHex}`);
    if (nextCursor <= sliceEnd) {
      remaining.push({
        workerIndex: remaining.length,
        startKey: nextCursor < startKey ? startKey : nextCursor,
        endKey: sliceEnd > endKey ? endKey : sliceEnd,
      });
    }
  }

  return {
    slices: remaining,
    alreadyExhausted: remaining.length === 0,
  };
}

/**
 * Validates a deserialized checkpoint object loaded from localStorage.
 */
export function sanitizeLoadedCheckpoint(raw: unknown): ScanCheckpoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ScanCheckpoint>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.targetAddress !== 'string' ||
    typeof obj.startHex !== 'string' ||
    typeof obj.endHex !== 'string' ||
    typeof obj.keysChecked !== 'number' ||
    !Number.isFinite(obj.keysChecked) ||
    obj.keysChecked < 0
  ) {
    return null;
  }

  try {
    const s = parseHexScalar(obj.startHex);
    const e = parseHexScalar(obj.endHex);
    if (e < s) return null;
  } catch {
    return null;
  }

  const buckets =
    Array.isArray(obj.visitedBuckets) && obj.visitedBuckets.length === KEYSPACE_MAP_BUCKETS
      ? obj.visitedBuckets.map((n) => (typeof n === 'number' && n > 0 ? Math.floor(n) : 0))
      : new Array<number>(KEYSPACE_MAP_BUCKETS).fill(0);

  const visitedBucketsCount = buckets.reduce((acc, v) => (v > 0 ? acc + 1 : acc), 0);

  const workerCheckpoints = Array.isArray(obj.workerCheckpoints)
    ? obj.workerCheckpoints.filter(
        (wc) =>
          wc &&
          typeof wc.workerIndex === 'number' &&
          typeof wc.sliceStartHex === 'string' &&
          typeof wc.sliceEndHex === 'string' &&
          typeof wc.nextCursorHex === 'string' &&
          typeof wc.keysChecked === 'number'
      )
    : [];

  if (workerCheckpoints.length === 0 && obj.strategy !== 'RANDOM') {
    return null;
  }

  const strategy =
    obj.strategy === 'RANDOM'
      ? 'RANDOM'
      : obj.strategy === 'ZERO_OVERLAP'
        ? 'ZERO_OVERLAP'
        : 'LINEAR';

  return {
    id: obj.id,
    savedAtMillis: typeof obj.savedAtMillis === 'number' ? obj.savedAtMillis : Date.now(),
    startedAtMillis: typeof obj.startedAtMillis === 'number' ? obj.startedAtMillis : Date.now(),
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label : 'Saved Verification',
    targetAddress: obj.targetAddress,
    startHex: obj.startHex,
    endHex: obj.endHex,
    mode: obj.mode === 'TURBO' || obj.mode === 'ULTRA' ? obj.mode : 'NORMAL',
    strategy,
    workerCount:
      typeof obj.workerCount === 'number' && obj.workerCount >= 1
        ? Math.floor(obj.workerCount)
        : Math.max(1, workerCheckpoints.length),
    source:
      obj.source === 'BUNDLED_ACTIVE' || obj.source === 'BUNDLED_ARCHIVE'
        ? obj.source
        : 'USER_CUSTOM',
    keysChecked: Math.floor(obj.keysChecked),
    elapsedMillis:
      typeof obj.elapsedMillis === 'number' && obj.elapsedMillis >= 0
        ? Math.floor(obj.elapsedMillis)
        : 0,
    visitedBuckets: buckets,
    visitedBucketsCount,
    permutationSeedHex:
      typeof obj.permutationSeedHex === 'string' ? obj.permutationSeedHex : undefined,
    workerCheckpoints,
  };
}
