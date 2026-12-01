export const PERMUTED_BLOCK_SIZE = 16384n;

export function choosePermutationBlockSize(totalKeys: bigint): bigint {
  if (totalKeys <= 1024n) return 1n;
  if (totalKeys <= 65536n) return 64n;
  return PERMUTED_BLOCK_SIZE;
}

export function computeTotalBlocks(totalKeys: bigint, blockSize: bigint): bigint {
  return (totalKeys + blockSize - 1n) / blockSize;
}

const MASK_64 = (1n << 64n) - 1n;

function mixFeistelRound(right: bigint, round: bigint, seed: bigint, halfMask: bigint): bigint {
  let z = (right ^ seed ^ (round * 0x9e3779b97f4a7c15n)) & MASK_64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
  z = (z ^ (z >> 31n)) & MASK_64;
  // Fold higher entropy down when half-width k < 64
  return (z ^ (z >> 17n) ^ (z >> 33n)) & halfMask;
}

/**
 * 4-round balanced Feistel bijection with cycle-walking over [0, domainSize - 1].
 * Guaranteed 1-to-1 permutation for any domainSize >= 1n with zero collisions or duplicates.
 */
export function permuteIndex(index: bigint, domainSize: bigint, seed: bigint): bigint {
  if (domainSize <= 1n) return 0n;
  if (index < 0n || index >= domainSize) {
    throw new RangeError('Permutation index out of bounds');
  }

  const maxVal = domainSize - 1n;
  const bits = maxVal.toString(2).length;
  const halfBits = BigInt(Math.max(1, Math.ceil(bits / 2)));
  const halfMask = (1n << halfBits) - 1n;

  let val = index;
  do {
    let left = (val >> halfBits) & halfMask;
    let right = val & halfMask;
    for (let r = 0n; r < 4n; r++) {
      const f = mixFeistelRound(right, r, seed, halfMask);
      const nextRight = left ^ f;
      left = right;
      right = nextRight;
    }
    val = (left << halfBits) | right;
  } while (val >= domainSize);

  return val;
}

export interface PermutedBlockBounds {
  logicalIndex: bigint;
  permutedIndex: bigint;
  blockStart: bigint;
  blockEnd: bigint;
}

export function getPermutedBlockBounds(
  startKey: bigint,
  endKey: bigint,
  blockSize: bigint,
  totalBlocks: bigint,
  logicalIndex: bigint,
  seed: bigint
): PermutedBlockBounds {
  const permutedIndex = permuteIndex(logicalIndex, totalBlocks, seed);
  const blockStart = startKey + permutedIndex * blockSize;
  const rawEnd = blockStart + blockSize - 1n;
  const blockEnd = rawEnd > endKey ? endKey : rawEnd;
  return {
    logicalIndex,
    permutedIndex,
    blockStart,
    blockEnd,
  };
}

export function generatePermutationSeedHex(): string {
  const bytes = new Uint8Array(new ArrayBuffer(8));
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}
