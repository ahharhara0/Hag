import type { KeyRangeSlice } from './models';
import { splitScanRange } from './splitRange';
import { parseHexScalar } from './validation';

export interface ParsedRangeInput {
  startHex: string;
  endHex: string;
  startKey: bigint;
  endKey: bigint;
}

export type RangeExportFormat = 'COLON_ONLY' | 'DETAILED';

export interface BigIntSlice {
  index: bigint;
  startKey: bigint;
  endKey: bigint;
}

export interface VirtualSplitPlan {
  startKey: bigint;
  endKey: bigint;
  totalKeys: bigint;
  requestedCount: bigint;
  effectiveCount: bigint;
  clampedBySpan: boolean;
  baseSliceSize: bigint;
  remainder: bigint;
}

export interface DeviceCapabilitiesInput {
  isMobileViewport?: boolean;
  isCoarsePointer?: boolean;
  deviceMemoryGb?: number | null;
}

export interface DeviceExportProfile {
  isConstrained: boolean;
  profileName: string;
  safeBatchMax: number;
  defaultBatchSize: number;
  safeCopyMax: number;
  pageSize: number;
}

const SUFFIX_MULTIPLIERS: Record<string, bigint> = {
  k: 1_000n,
  m: 1_000_000n,
  b: 1_000_000_000n,
  t: 1_000_000_000_000n,
};

/**
 * Parses an unlimited positive BigInt part count.
 * Accepts plain integers, comma/underscore grouping, and optional K/M/B/T suffix (e.g. "1T" -> 1_000_000_000_000n).
 */
export function parsePartsCountBigInt(raw: string): bigint {
  const cleaned = raw.trim().replace(/[\s,_]+/g, '');
  if (!cleaned) {
    throw new Error('Number of sub-ranges is required');
  }

  const match = /^(\d+)([kmbt])?$/i.exec(cleaned);
  if (!match) {
    throw new Error('Enter a whole number >= 1 (e.g. 100, 1000000000000, or 1T)');
  }

  const base = BigInt(match[1]);
  const suffix = match[2]?.toLowerCase();
  const value = suffix ? base * SUFFIX_MULTIPLIERS[suffix] : base;

  if (value < 1n) {
    throw new Error('Number of sub-ranges must be at least 1');
  }

  return value;
}

/**
 * Parses a combined key range string like "400000000000000000:7fffffffffffffffff"
 * (also accepts "..", "-", or whitespace separators and optional "0x" prefixes).
 */
export function parseRangeString(raw: string): ParsedRangeInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Range input is required');
  }

  const parts = trimmed
    .split(/\s*(?::|\.\.|-|\s)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length !== 2) {
    throw new Error('Enter range as startHex:endHex (e.g. 400000000000000000:7fffffffffffffffff)');
  }

  const startKey = parseHexScalar(parts[0]);
  const endKey = parseHexScalar(parts[1]);

  if (endKey < startKey) {
    throw new Error('End key must be greater than or equal to start key');
  }

  return {
    startHex: startKey.toString(16),
    endHex: endKey.toString(16),
    startKey,
    endKey,
  };
}

/**
 * Computes an O(1) virtual split plan supporting arbitrary BigInt sub-range counts
 * (e.g., 1 trillion+ parts) with zero array allocation.
 */
export function createVirtualSplitPlan(
  startHex: string,
  endHex: string,
  requestedParts: bigint
): VirtualSplitPlan {
  if (requestedParts < 1n) {
    throw new Error('Number of sub-ranges must be >= 1');
  }

  const startKey = parseHexScalar(startHex);
  const endKey = parseHexScalar(endHex);

  if (endKey < startKey) {
    throw new Error('End key must be greater than or equal to start key');
  }

  const totalKeys = endKey - startKey + 1n;
  const clampedBySpan = requestedParts > totalKeys;
  const effectiveCount = clampedBySpan ? totalKeys : requestedParts;

  const baseSliceSize = totalKeys / effectiveCount;
  const remainder = totalKeys % effectiveCount;

  return {
    startKey,
    endKey,
    totalKeys,
    requestedCount: requestedParts,
    effectiveCount,
    clampedBySpan,
    baseSliceSize,
    remainder,
  };
}

/**
 * Returns the exact [startKey, endKey] for any 0-based index in O(1) time.
 */
export function getVirtualSliceAt(plan: VirtualSplitPlan, index: bigint): BigIntSlice {
  if (index < 0n || index >= plan.effectiveCount) {
    throw new Error('Sub-range index out of bounds');
  }

  if (index < plan.remainder) {
    const sliceSize = plan.baseSliceSize + 1n;
    const startKey = plan.startKey + index * sliceSize;
    return {
      index,
      startKey,
      endKey: startKey + sliceSize - 1n,
    };
  }

  const sliceSize = plan.baseSliceSize;
  const startKey = plan.startKey + plan.remainder + index * sliceSize;
  return {
    index,
    startKey,
    endKey: startKey + sliceSize - 1n,
  };
}

/**
 * Materializes only a bounded window of slices starting at 0-based startIndex.
 */
export function getVirtualSliceWindow(
  plan: VirtualSplitPlan,
  startIndex: bigint,
  count: number
): BigIntSlice[] {
  if (count <= 0 || startIndex >= plan.effectiveCount) {
    return [];
  }

  const safeStart = startIndex < 0n ? 0n : startIndex;
  const remaining = plan.effectiveCount - safeStart;
  const targetCount = BigInt(count) < remaining ? count : Number(remaining);

  const slices: BigIntSlice[] = new Array(targetCount);
  let current = getVirtualSliceAt(plan, safeStart);
  slices[0] = current;

  for (let i = 1; i < targetCount; i++) {
    const idx = safeStart + BigInt(i);
    const sliceSize = idx < plan.remainder ? plan.baseSliceSize + 1n : plan.baseSliceSize;
    const nextStart = current.endKey + 1n;
    current = {
      index: idx,
      startKey: nextStart,
      endKey: nextStart + sliceSize - 1n,
    };
    slices[i] = current;
  }

  return slices;
}

export function computeDeviceExportProfile(
  capabilities: DeviceCapabilitiesInput = {}
): DeviceExportProfile {
  const lowRam =
    typeof capabilities.deviceMemoryGb === 'number' &&
    Number.isFinite(capabilities.deviceMemoryGb) &&
    capabilities.deviceMemoryGb <= 4;

  const isConstrained = Boolean(
    capabilities.isMobileViewport || capabilities.isCoarsePointer || lowRam
  );

  if (isConstrained) {
    return {
      isConstrained: true,
      profileName: 'Phone-Safe Profile',
      safeBatchMax: 25_000,
      defaultBatchSize: 10_000,
      safeCopyMax: 5_000,
      pageSize: 50,
    };
  }

  return {
    isConstrained: false,
    profileName: 'Desktop Profile',
    safeBatchMax: 100_000,
    defaultBatchSize: 25_000,
    safeCopyMax: 10_000,
    pageSize: 100,
  };
}

export function estimateFullTxtBytes(
  plan: VirtualSplitPlan,
  format: RangeExportFormat
): bigint {
  const avgHexLen = BigInt(plan.endKey.toString(16).length);
  const perLineBytes =
    format === 'COLON_ONLY'
      ? avgHexLen * 2n + 2n
      : avgHexLen * 2n + 26n;
  return plan.effectiveCount * perLineBytes;
}

export function formatByteEstimate(bytes: bigint): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
  if (bytes < 1024n) {
    return `${bytes.toString()} B`;
  }

  let unitIndex = 0;
  let scaled = bytes * 10n;
  while (scaled >= 10240n && unitIndex < units.length - 1) {
    scaled /= 1024n;
    unitIndex++;
  }

  const whole = scaled / 10n;
  const tenths = scaled % 10n;
  return `${whole.toLocaleString()}.${tenths.toString()} ${units[unitIndex]}`;
}

export function formatBigIntSlicesAsTxt(
  slices: BigIntSlice[],
  format: RangeExportFormat = 'COLON_ONLY'
): string {
  if (format === 'COLON_ONLY') {
    const lines = new Array<string>(slices.length);
    for (let i = 0; i < slices.length; i++) {
      lines[i] = `${slices[i].startKey.toString(16)}:${slices[i].endKey.toString(16)}`;
    }
    return lines.join('\n');
  }

  const lines = new Array<string>(slices.length);
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    const count = slice.endKey - slice.startKey + 1n;
    lines[i] = `${(slice.index + 1n).toString()}\t${slice.startKey.toString(16)}:${slice.endKey.toString(16)}\t${count.toString()} keys`;
  }
  return lines.join('\n');
}

export interface SplitRangeResult {
  slices: KeyRangeSlice[];
  totalKeys: bigint;
  requestedCount: number;
  effectiveCount: number;
  clampedBySpan: boolean;
}

export function generateUserSplitRanges(
  startHex: string,
  endHex: string,
  partsCount: number
): SplitRangeResult {
  if (!Number.isInteger(partsCount) || partsCount < 1) {
    throw new Error('Number of parts must be an integer >= 1');
  }

  const startKey = parseHexScalar(startHex);
  const endKey = parseHexScalar(endHex);

  if (endKey < startKey) {
    throw new Error('End key must be greater than or equal to start key');
  }

  const totalKeys = endKey - startKey + 1n;
  const slices = splitScanRange(startKey, endKey, partsCount);

  return {
    slices,
    totalKeys,
    requestedCount: partsCount,
    effectiveCount: slices.length,
    clampedBySpan: slices.length < partsCount,
  };
}

export function formatSplitRangesAsTxt(
  slices: KeyRangeSlice[],
  format: RangeExportFormat = 'COLON_ONLY'
): string {
  if (format === 'COLON_ONLY') {
    return slices
      .map((slice) => `${slice.startKey.toString(16)}:${slice.endKey.toString(16)}`)
      .join('\n');
  }

  return slices
    .map((slice) => {
      const count = slice.endKey - slice.startKey + 1n;
      return `${slice.workerIndex + 1}\t${slice.startKey.toString(16)}:${slice.endKey.toString(16)}\t${count.toString()} keys`;
    })
    .join('\n');
}
