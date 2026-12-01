import type { KeyRangeSlice } from './models';

export function splitScanRange(
  startKey: bigint,
  endKey: bigint,
  workerCount: number
): KeyRangeSlice[] {
  if (workerCount < 1) {
    throw new Error('Worker count must be >= 1');
  }
  if (startKey > endKey) {
    throw new Error('Start key must be <= end key');
  }

  const span = endKey - startKey + 1n;
  const workerBig = BigInt(workerCount);
  const effectiveWorkers = span < workerBig ? Number(span) : workerCount;
  const effectiveBig = BigInt(effectiveWorkers);

  const quotient = span / effectiveBig;
  const remainder = Number(span % effectiveBig);

  const slices: KeyRangeSlice[] = [];
  let cursor = startKey;

  for (let index = 0; index < effectiveWorkers; index++) {
    const extra = index < remainder ? 1n : 0n;
    const sliceSize = quotient + extra;
    const sliceEnd = cursor + sliceSize - 1n;
    slices.push({
      workerIndex: index,
      startKey: cursor,
      endKey: sliceEnd,
    });
    cursor = sliceEnd + 1n;
  }

  return slices;
}
