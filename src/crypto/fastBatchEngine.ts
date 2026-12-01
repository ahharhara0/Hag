import { GENERATOR, isValidPrivateScalar } from './bitcoinAddressCodec';

export const SECP256K1_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
export const BATCH_AFFINE_SIZE = 2048;

const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const RMD_R1 = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
  3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
  1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
  4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
]);

const RMD_R2 = new Uint8Array([
  5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
  6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
  15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
  8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
  12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
]);

const RMD_S1 = new Uint8Array([
  11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
  7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
  11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
  11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
  9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
]);

const RMD_S2 = new Uint8Array([
  8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
  9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
  9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
  15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
  8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
]);

function rotl32(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n));
}

function swap32(x: number): number {
  return (
    ((x & 0xff) << 24) |
    ((x & 0xff00) << 8) |
    ((x >>> 8) & 0xff00) |
    ((x >>> 24) & 0xff)
  );
}

/**
 * Converts a 20-byte hash160 Uint8Array into 5 little-endian Int32 words
 * matching the output of fastHash160IntoWords.
 */
export function targetHash160ToWords(hash20: Uint8Array): Int32Array {
  if (hash20.length !== 20) {
    throw new Error('Target hash160 must be 20 bytes');
  }
  const words = new Int32Array(5);
  for (let i = 0; i < 5; i++) {
    const o = i * 4;
    words[i] =
      hash20[o] |
      (hash20[o + 1] << 8) |
      (hash20[o + 2] << 16) |
      (hash20[o + 3] << 24);
  }
  return words;
}

/**
 * Zero-allocation single-block SHA-256 + single-block RIPEMD-160 over a compressed
 * secp256k1 point (x, y). Writes 5 little-endian Int32 words into out5Words.
 */
export class FastHash160Scratch {
  private readonly shaW = new Int32Array(64);
  private readonly rmdM = new Int32Array(16);

  constructor() {
    // SHA-256 constant padding for 33-byte input (single 64-byte block):
    // byte 33 = 0x80, bytes 34..61 = 0, bit length = 264 (0x00000108) in word 15
    this.shaW[9] = 0;
    this.shaW[10] = 0;
    this.shaW[11] = 0;
    this.shaW[12] = 0;
    this.shaW[13] = 0;
    this.shaW[14] = 0;
    this.shaW[15] = 264;

    // RIPEMD-160 constant padding for 32-byte input (single 64-byte block):
    // byte 32 = 0x80 (little-endian 0x00000080 in word 8), bit length = 256 in word 14
    this.rmdM[8] = 0x80;
    this.rmdM[9] = 0;
    this.rmdM[10] = 0;
    this.rmdM[11] = 0;
    this.rmdM[12] = 0;
    this.rmdM[13] = 0;
    this.rmdM[14] = 256;
    this.rmdM[15] = 0;
  }

  computeHash160Words(x: bigint, y: bigint, out5Words: Int32Array): void {
    const w = this.shaW;
    const prefix = (y & 1n) === 0n ? 0x02 : 0x03;

    // Pack 33-byte compressed pubkey [prefix, x_0..x_31] directly into 9 big-endian int32 words
    // Word 0: [prefix, x_31, x_30, x_29] (top 24 bits of x)
    const x0 = Number((x >> 232n) & 0xffffffn);
    w[0] = (prefix << 24) | x0;
    w[1] = Number((x >> 200n) & 0xffffffffn) | 0;
    w[2] = Number((x >> 168n) & 0xffffffffn) | 0;
    w[3] = Number((x >> 136n) & 0xffffffffn) | 0;
    w[4] = Number((x >> 104n) & 0xffffffffn) | 0;
    w[5] = Number((x >> 72n) & 0xffffffffn) | 0;
    w[6] = Number((x >> 40n) & 0xffffffffn) | 0;
    w[7] = Number((x >> 8n) & 0xffffffffn) | 0;
    // Word 8: [lowest byte of x, 0x80, 0x00, 0x00]
    w[8] = ((Number(x & 0xffn) << 24) | 0x00800000) | 0;

    for (let i = 16; i < 64; i++) {
      const s0w = w[i - 15];
      const s0 =
        ((s0w >>> 7) | (s0w << 25)) ^
        ((s0w >>> 18) | (s0w << 14)) ^
        (s0w >>> 3);
      const s1w = w[i - 2];
      const s1 =
        ((s1w >>> 17) | (s1w << 15)) ^
        ((s1w >>> 19) | (s1w << 13)) ^
        (s1w >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = 0x6a09e667 | 0;
    let b = 0xbb67ae85 | 0;
    let c = 0x3c6ef372 | 0;
    let d = 0xa54ff53a | 0;
    let e = 0x510e527f | 0;
    let f = 0x9b05688c | 0;
    let g = 0x1f83d9ab | 0;
    let h = 0x5be0cd19 | 0;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    // Byte-swap SHA-256 big-endian output into RIPEMD-160 little-endian message words
    const m = this.rmdM;
    m[0] = swap32((0x6a09e667 + a) | 0);
    m[1] = swap32((0xbb67ae85 + b) | 0);
    m[2] = swap32((0x3c6ef372 + c) | 0);
    m[3] = swap32((0xa54ff53a + d) | 0);
    m[4] = swap32((0x510e527f + e) | 0);
    m[5] = swap32((0x9b05688c + f) | 0);
    m[6] = swap32((0x1f83d9ab + g) | 0);
    m[7] = swap32((0x5be0cd19 + h) | 0);

    // RIPEMD-160 compression
    let al = 0x67452301 | 0;
    let bl = 0xefcdab89 | 0;
    let cl = 0x98badcfe | 0;
    let dl = 0x10325476 | 0;
    let el = 0xc3d2e1f0 | 0;

    let ar = al;
    let br = bl;
    let cr = cl;
    let dr = dl;
    let er = el;

    for (let j = 0; j < 80; j++) {
      let fl: number;
      let kl: number;
      let fr: number;
      let kr: number;

      if (j < 16) {
        fl = bl ^ cl ^ dl;
        kl = 0x00000000;
        fr = br ^ (cr | ~dr);
        kr = 0x50a28be6;
      } else if (j < 32) {
        fl = (bl & cl) | (~bl & dl);
        kl = 0x5a827999;
        fr = (br & dr) | (cr & ~dr);
        kr = 0x5c4dd124;
      } else if (j < 48) {
        fl = (bl | ~cl) ^ dl;
        kl = 0x6ed9eba1;
        fr = (br | ~cr) ^ dr;
        kr = 0x6d703ef3;
      } else if (j < 64) {
        fl = (bl & dl) | (cl & ~dl);
        kl = 0x8f1bbcdc;
        fr = (br & cr) | (~br & dr);
        kr = 0x7a6d76e9;
      } else {
        fl = bl ^ (cl | ~dl);
        kl = 0xa953fd4e;
        fr = br ^ cr ^ dr;
        kr = 0x00000000;
      }

      const tl = (rotl32((al + fl + m[RMD_R1[j]] + kl) | 0, RMD_S1[j]) + el) | 0;
      al = el;
      el = dl;
      dl = rotl32(cl, 10);
      cl = bl;
      bl = tl;

      const tr = (rotl32((ar + fr + m[RMD_R2[j]] + kr) | 0, RMD_S2[j]) + er) | 0;
      ar = er;
      er = dr;
      dr = rotl32(cr, 10);
      cr = br;
      br = tr;
    }

    const t = (0xefcdab89 + cl + dr) | 0;
    out5Words[1] = (0x98badcfe + dl + er) | 0;
    out5Words[2] = (0x10325476 + el + ar) | 0;
    out5Words[3] = (0xc3d2e1f0 + al + br) | 0;
    out5Words[4] = (0x67452301 + bl + cr) | 0;
    out5Words[0] = t;
  }
}

export function modP(x: bigint): bigint {
  const r = x % SECP256K1_P;
  return r < 0n ? r + SECP256K1_P : r;
}

/**
 * Modular multiplicative inverse modulo SECP256K1_P using Extended Euclidean Algorithm.
 */
export function modInvP(a: bigint): bigint {
  let u = modP(a);
  if (u === 0n) {
    throw new Error('Zero has no modular inverse');
  }
  let v = SECP256K1_P;
  let x1 = 1n;
  let x2 = 0n;

  while (u !== 1n) {
    const q = v / u;
    const r = v - q * u;
    const x = x2 - q * x1;
    v = u;
    u = r;
    x2 = x1;
    x1 = x;
  }

  return modP(x1);
}

/**
 * Montgomery Batch Affine EC Point Stepper:
 * Holds `batchSize` contiguous affine points P_i = (baseKey + i) * G and advances
 * ALL `activeCount` points by +stride*G using ONLY ONE modular inverse per batch.
 */
export class BatchAffineCursor {
  readonly batchSize: number;
  readonly xs: bigint[];
  readonly ys: bigint[];
  private readonly dx: bigint[];
  private readonly prefix: bigint[];
  private readonly zeroMask: Uint8Array;
  private readonly strideX: bigint;
  private readonly strideY: bigint;
  private readonly offX: bigint[];
  private readonly offY: bigint[];

  constructor(batchSize = BATCH_AFFINE_SIZE) {
    this.batchSize = batchSize;
    this.xs = new Array<bigint>(batchSize);
    this.ys = new Array<bigint>(batchSize);
    this.dx = new Array<bigint>(batchSize);
    this.prefix = new Array<bigint>(batchSize);
    this.zeroMask = new Uint8Array(batchSize);
    this.offX = new Array<bigint>(batchSize);
    this.offY = new Array<bigint>(batchSize);

    let pt = GENERATOR;
    for (let i = 1; i < batchSize; i++) {
      const aff = pt.toAffine();
      this.offX[i] = aff.x;
      this.offY[i] = aff.y;
      pt = pt.add(GENERATOR);
    }
    const strideAffine = pt.toAffine();
    this.strideX = strideAffine.x;
    this.strideY = strideAffine.y;
  }

  initAt(startKey: bigint, activeCount: number): void {
    if (!isValidPrivateScalar(startKey)) {
      throw new Error('Start scalar out of range');
    }
    const n = Math.min(this.batchSize, activeCount);
    if (n <= 0) return;

    const p0 = GENERATOR.multiply(startKey).toAffine();
    const x0 = p0.x;
    const y0 = p0.y;
    this.xs[0] = x0;
    this.ys[0] = y0;

    if (n === 1) return;

    const offX = this.offX;
    const offY = this.offY;
    const dx = this.dx;
    const pref = this.prefix;
    const zeroMask = this.zeroMask;

    let hasEdgeCase = false;
    let running = 1n;

    for (let i = 1; i < n; i++) {
      let diff = offX[i] - x0;
      if (diff < 0n) diff += SECP256K1_P;
      if (diff === 0n) {
        zeroMask[i] = 1;
        hasEdgeCase = true;
        dx[i] = 1n;
      } else {
        zeroMask[i] = 0;
        dx[i] = diff;
      }
      running = (running * dx[i]) % SECP256K1_P;
      pref[i] = running;
    }

    let inv = modInvP(pref[n - 1]);

    for (let i = n - 1; i >= 1; i--) {
      const invDx = i > 1 ? (inv * pref[i - 1]) % SECP256K1_P : inv;
      inv = (inv * dx[i]) % SECP256K1_P;

      if (hasEdgeCase && zeroMask[i] === 1) {
        const aff = GENERATOR.multiply(startKey + BigInt(i)).toAffine();
        this.xs[i] = aff.x;
        this.ys[i] = aff.y;
        continue;
      }

      const ox = offX[i];
      const oy = offY[i];
      let dy = oy - y0;
      if (dy < 0n) dy += SECP256K1_P;

      const lambda = (dy * invDx) % SECP256K1_P;
      let x3 = (lambda * lambda - x0 - ox) % SECP256K1_P;
      if (x3 < 0n) x3 += SECP256K1_P;
      let y3 = (lambda * (x0 - x3) - y0) % SECP256K1_P;
      if (y3 < 0n) y3 += SECP256K1_P;

      this.xs[i] = x3;
      this.ys[i] = y3;
    }
  }

  /**
   * Advances all `activeCount` affine points by +batchSize*G using 1 modular inverse.
   * `nextBaseKey` is used strictly as a rare fallback if deltaX == 0 (at most once per 2^256).
   */
  stepBatch(activeCount: number, nextBaseKey: bigint): void {
    const n = Math.min(this.batchSize, activeCount);
    if (n <= 0) return;

    const sx = this.strideX;
    const sy = this.strideY;
    const xs = this.xs;
    const ys = this.ys;
    const dx = this.dx;
    const pref = this.prefix;
    const zeroMask = this.zeroMask;

    let hasEdgeCase = false;
    let running = 1n;

    for (let i = 0; i < n; i++) {
      let diff = sx - xs[i];
      if (diff < 0n) diff += SECP256K1_P;
      if (diff === 0n) {
        zeroMask[i] = 1;
        hasEdgeCase = true;
        dx[i] = 1n;
      } else {
        zeroMask[i] = 0;
        dx[i] = diff;
      }
      running = (running * dx[i]) % SECP256K1_P;
      pref[i] = running;
    }

    let inv = modInvP(pref[n - 1]);

    for (let i = n - 1; i >= 0; i--) {
      const invDx = i > 0 ? (inv * pref[i - 1]) % SECP256K1_P : inv;
      inv = (inv * dx[i]) % SECP256K1_P;

      if (hasEdgeCase && zeroMask[i] === 1) {
        const aff = GENERATOR.multiply(nextBaseKey + BigInt(i)).toAffine();
        xs[i] = aff.x;
        ys[i] = aff.y;
        continue;
      }

      const xi = xs[i];
      const yi = ys[i];
      let dy = sy - yi;
      if (dy < 0n) dy += SECP256K1_P;

      const lambda = (dy * invDx) % SECP256K1_P;
      let x3 = (lambda * lambda - xi - sx) % SECP256K1_P;
      if (x3 < 0n) x3 += SECP256K1_P;
      let y3 = (lambda * (xi - x3) - yi) % SECP256K1_P;
      if (y3 < 0n) y3 += SECP256K1_P;

      xs[i] = x3;
      ys[i] = y3;
    }
  }
}

/**
 * Generates an unbiased cryptographically random scalar inside [startKey, endKey].
 */
export function randomScalarInRange(
  startKey: bigint,
  endKey: bigint,
  fillRandomBytes?: (buf: Uint8Array<ArrayBuffer>) => void
): bigint {
  if (endKey <= startKey) return startKey;
  const span = endKey - startKey + 1n;
  const bitLen = span.toString(2).length;
  const byteLen = Math.ceil(bitLen / 8);
  const topBits = bitLen % 8;
  const topMask = topBits === 0 ? 0xff : (1 << topBits) - 1;
  const buf = new Uint8Array(new ArrayBuffer(byteLen));

  const fill =
    fillRandomBytes ??
    ((target: Uint8Array<ArrayBuffer>) => {
      globalThis.crypto.getRandomValues(target);
    });

  // Unbiased rejection sampling (expected <= 2 iterations)
  while (true) {
    fill(buf);
    buf[0] &= topMask;
    let candidate = 0n;
    for (let i = 0; i < byteLen; i++) {
      candidate = (candidate << 8n) | BigInt(buf[i]);
    }
    if (candidate < span) {
      return startKey + candidate;
    }
  }
}
