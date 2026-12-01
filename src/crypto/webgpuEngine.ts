import { GENERATOR } from './bitcoinAddressCodec';
import { SECP256K1_P } from './fastBatchEngine';

function modP(a: bigint): bigint {
  const r = a % SECP256K1_P;
  return r >= 0n ? r : r + SECP256K1_P;
}

function invertModP(a: bigint): bigint {
  let t = 0n;
  let newT = 1n;
  let r = SECP256K1_P;
  let newR = modP(a);
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r > 1n) throw new Error('Non-invertible scalar mod p');
  return t < 0n ? t + SECP256K1_P : t;
}

export interface WebGpuProbeResult {
  supported: boolean;
  adapterLabel: string;
  maxWorkgroups: number;
  recommendedThreadCount: number;
  recommendedKeysPerThread: number;
  reason?: string;
}

/**
 * Converts a 256-bit BigInt into 16 little-endian 16-bit limbs stored in u32 slots
 * so 16x16=32-bit products never overflow core WGSL u32 arithmetic.
 */
export function bigintToU16Limbs(value: bigint): Uint32Array {
  const limbs = new Uint32Array(16);
  let v = value;
  for (let i = 0; i < 16; i++) {
    limbs[i] = Number(v & 0xffffn);
    v >>= 16n;
  }
  return limbs;
}

export function u16LimbsToBigint(limbs: Uint32Array): bigint {
  let out = 0n;
  for (let i = 15; i >= 0; i--) {
    out = (out << 16n) | BigInt(limbs[i] & 0xffff);
  }
  return out;
}

export function hash20ToLittleEndianU32Words(hash20: Uint8Array): Uint32Array {
  if (hash20.length !== 20) {
    throw new Error('Expected 20-byte Hash160');
  }
  const words = new Uint32Array(5);
  for (let i = 0; i < 5; i++) {
    const o = i * 4;
    words[i] =
      (hash20[o] |
        (hash20[o + 1] << 8) |
        (hash20[o + 2] << 16) |
        (hash20[o + 3] << 24)) >>>
      0;
  }
  return words;
}

export function selectWebGpuDispatchConfig(maxStorageBytes?: number, maxWorkgroupStorage?: number): {
  threadCount: number;
  keysPerThread: number;
} {
  const safeWgStorage = maxWorkgroupStorage ?? 16384;
  const safeStorage = maxStorageBytes ?? 128 * 1024 * 1024;
  if (safeWgStorage < 12288) {
    return { threadCount: 1024, keysPerThread: 16 };
  }
  if (safeStorage >= 64 * 1024 * 1024) {
    return { threadCount: 4096, keysPerThread: 32 };
  }
  return { threadCount: 2048, keysPerThread: 16 };
}

export async function probeWebGpuSupport(): Promise<WebGpuProbeResult> {
  try {
    const navGpu = (navigator as Navigator & {
      gpu?: {
        requestAdapter: (opts?: { powerPreference?: string }) => Promise<{
          info?: { description?: string; vendor?: string; architecture?: string };
          limits?: {
            maxComputeWorkgroupsPerDimension?: number;
            maxStorageBufferBindingSize?: number;
            maxComputeWorkgroupStorageSize?: number;
          };
        } | null>;
      };
    }).gpu;

    if (!navGpu || typeof navGpu.requestAdapter !== 'function') {
      return {
        supported: false,
        adapterLabel: 'Unavailable',
        maxWorkgroups: 0,
        recommendedThreadCount: GPU_THREAD_COUNT,
        recommendedKeysPerThread: GPU_KEYS_PER_THREAD,
        reason: 'WebGPU API not exposed in this runtime',
      };
    }

    const adapter = await navGpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return {
        supported: false,
        adapterLabel: 'No GPU Adapter',
        maxWorkgroups: 0,
        recommendedThreadCount: GPU_THREAD_COUNT,
        recommendedKeysPerThread: GPU_KEYS_PER_THREAD,
        reason: 'No hardware WebGPU adapter available',
      };
    }

    const desc =
      adapter.info?.description ||
      adapter.info?.architecture ||
      adapter.info?.vendor ||
      'WebGPU Compute Adapter';

    const cfg = selectWebGpuDispatchConfig(
      adapter.limits?.maxStorageBufferBindingSize,
      adapter.limits?.maxComputeWorkgroupStorageSize
    );

    return {
      supported: true,
      adapterLabel: desc,
      maxWorkgroups: adapter.limits?.maxComputeWorkgroupsPerDimension ?? 65535,
      recommendedThreadCount: cfg.threadCount,
      recommendedKeysPerThread: cfg.keysPerThread,
    };
  } catch (err) {
    return {
      supported: false,
      adapterLabel: 'Unavailable',
      maxWorkgroups: 0,
      recommendedThreadCount: GPU_THREAD_COUNT,
      recommendedKeysPerThread: GPU_KEYS_PER_THREAD,
      reason: err instanceof Error ? err.message : 'WebGPU probe failed',
    };
  }
}

/**
 * Workgroup-Batched Montgomery WGSL Compute Shader:
 * - Module-scope constant SHA-256 & RIPEMD-160 tables (zero per-call stack spills).
 * - Early-exit on h0 != params.target0 before final RIPEMD-160 rounds & h1..h4.
 * - Fused Hillis-Steele parallel prefix & suffix products in var<workgroup> shared memory
 *   across all 64 workgroup lanes (cutting barriers in half, 1 fe_inv per 64 threads).
 */
export const SECP256K1_WGSL_SHADER = /* wgsl */ `
struct Params {
  keysPerThread: u32,
  threadCount: u32,
  target0: u32,
  target1: u32,
  target2: u32,
  target3: u32,
  target4: u32,
  pad0: u32,
  gx: array<u32, 16>,
  gy: array<u32, 16>,
  strideX: array<u32, 16>,
  strideY: array<u32, 16>,
};

struct ThreadPoint {
  x: array<u32, 16>,
  y: array<u32, 16>,
};

struct MatchResult {
  found: atomic<u32>,
  threadIdx: u32,
  keyOffset: u32,
  pad: u32,
};

const SHA_K = array<u32, 64>(
  0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
  0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
  0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
  0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
  0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
  0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
  0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
  0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
);

const RMD_R1 = array<u32, 80>(
  0u,1u,2u,3u,4u,5u,6u,7u,8u,9u,10u,11u,12u,13u,14u,15u,
  7u,4u,13u,1u,10u,6u,15u,3u,12u,0u,9u,5u,2u,14u,11u,8u,
  3u,10u,14u,4u,9u,15u,8u,1u,2u,7u,0u,6u,13u,11u,5u,12u,
  1u,9u,11u,10u,0u,8u,12u,4u,13u,3u,7u,15u,14u,5u,6u,2u,
  4u,0u,5u,9u,7u,12u,2u,10u,14u,1u,3u,8u,11u,6u,15u,13u
);

const RMD_R2 = array<u32, 80>(
  5u,14u,7u,0u,9u,2u,11u,4u,13u,6u,15u,8u,1u,10u,3u,12u,
  6u,11u,3u,7u,0u,13u,5u,10u,14u,15u,8u,12u,4u,9u,1u,2u,
  15u,5u,1u,3u,7u,14u,6u,9u,11u,8u,12u,2u,10u,0u,4u,13u,
  8u,6u,4u,1u,3u,11u,15u,0u,5u,12u,2u,13u,9u,7u,10u,14u,
  12u,15u,10u,4u,1u,5u,8u,7u,6u,2u,13u,14u,0u,3u,9u,11u
);

const RMD_S1 = array<u32, 80>(
  11u,14u,15u,12u,5u,8u,7u,9u,11u,13u,14u,15u,6u,7u,9u,8u,
  7u,6u,8u,13u,11u,9u,7u,15u,7u,12u,15u,9u,11u,7u,13u,12u,
  11u,13u,6u,7u,14u,9u,13u,15u,14u,8u,13u,6u,5u,12u,7u,5u,
  11u,12u,14u,15u,14u,15u,9u,8u,9u,14u,5u,6u,8u,6u,5u,12u,
  9u,15u,5u,11u,6u,8u,13u,12u,5u,12u,13u,14u,11u,8u,5u,6u
);

const RMD_S2 = array<u32, 80>(
  8u,9u,9u,11u,13u,15u,15u,5u,7u,7u,8u,11u,14u,14u,12u,6u,
  9u,13u,15u,7u,12u,8u,9u,11u,7u,7u,12u,7u,6u,15u,13u,11u,
  9u,7u,15u,11u,8u,6u,6u,14u,12u,13u,5u,14u,13u,13u,7u,5u,
  15u,5u,8u,11u,14u,14u,6u,14u,6u,9u,12u,9u,12u,5u,15u,8u,
  8u,5u,12u,9u,12u,5u,14u,6u,8u,13u,6u,5u,15u,13u,11u,11u
);

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> points: array<ThreadPoint>;
@group(0) @binding(2) var<storage, read_write> result: MatchResult;

var<workgroup> wg_pref: array<array<u32, 16>, 64>;
var<workgroup> wg_suff: array<array<u32, 16>, 64>;
var<workgroup> wg_total_inv: array<u32, 16>;

fn p_limb(i: u32) -> u32 {
  if (i == 0u) { return 0xfc2fu; }
  if (i == 1u) { return 0xffffu; }
  if (i == 2u) { return 0xfeffu; }
  return 0xffffu;
}

fn fe_zero() -> array<u32, 16> {
  var r: array<u32, 16>;
  for (var i = 0u; i < 16u; i = i + 1u) { r[i] = 0u; }
  return r;
}

fn fe_one() -> array<u32, 16> {
  var r = fe_zero();
  r[0] = 1u;
  return r;
}

fn fe_is_zero(a: array<u32, 16>) -> bool {
  var acc = 0u;
  for (var i = 0u; i < 16u; i = i + 1u) { acc = acc | a[i]; }
  return acc == 0u;
}

fn fe_gte_p(a: array<u32, 16>) -> bool {
  for (var idx = 16u; idx > 0u; idx = idx - 1u) {
    let i = idx - 1u;
    let pi = p_limb(i);
    if (a[i] > pi) { return true; }
    if (a[i] < pi) { return false; }
  }
  return true;
}

fn fe_add(a: array<u32, 16>, b: array<u32, 16>) -> array<u32, 16> {
  var r: array<u32, 16>;
  var carry = 0u;
  for (var i = 0u; i < 16u; i = i + 1u) {
    let s = a[i] + b[i] + carry;
    r[i] = s & 0xffffu;
    carry = s >> 16u;
  }
  if (carry != 0u || fe_gte_p(r)) {
    var borrow = 0i;
    for (var i = 0u; i < 16u; i = i + 1u) {
      let diff = i32(r[i]) - i32(p_limb(i)) - borrow;
      if (diff < 0) {
        r[i] = u32(diff + 65536);
        borrow = 1;
      } else {
        r[i] = u32(diff);
        borrow = 0;
      }
    }
  }
  return r;
}

fn fe_sub(a: array<u32, 16>, b: array<u32, 16>) -> array<u32, 16> {
  var r: array<u32, 16>;
  var borrow = 0i;
  for (var i = 0u; i < 16u; i = i + 1u) {
    let diff = i32(a[i]) - i32(b[i]) - borrow;
    if (diff < 0) {
      r[i] = u32(diff + 65536);
      borrow = 1;
    } else {
      r[i] = u32(diff);
      borrow = 0;
    }
  }
  if (borrow != 0) {
    var carry = 0u;
    for (var i = 0u; i < 16u; i = i + 1u) {
      let s = r[i] + p_limb(i) + carry;
      r[i] = s & 0xffffu;
      carry = s >> 16u;
    }
  }
  return r;
}

fn fe_mul(a: array<u32, 16>, b: array<u32, 16>) -> array<u32, 16> {
  var acc: array<u32, 32>;
  for (var i = 0u; i < 32u; i = i + 1u) { acc[i] = 0u; }

  for (var i = 0u; i < 16u; i = i + 1u) {
    var carry = 0u;
    let ai = a[i];
    for (var j = 0u; j < 16u; j = j + 1u) {
      let sum = acc[i + j] + ai * b[j] + carry;
      acc[i + j] = sum & 0xffffu;
      carry = sum >> 16u;
    }
    acc[i + 16u] = acc[i + 16u] + carry;
  }

  for (var pass = 0u; pass < 2u; pass = pass + 1u) {
    var carry977 = 0u;
    for (var i = 0u; i < 16u; i = i + 1u) {
      let hi = acc[i + 16u];
      acc[i + 16u] = 0u;
      let prod = acc[i] + hi * 977u + carry977;
      acc[i] = prod & 0xffffu;
      carry977 = prod >> 16u;
      let s2 = acc[i + 2u] + hi;
      acc[i + 2u] = s2 & 0xffffu;
      acc[i + 3u] = acc[i + 3u] + (s2 >> 16u);
    }
    var c = carry977;
    var k = 16u;
    while (c != 0u && k < 32u) {
      let s = acc[k] + c;
      acc[k] = s & 0xffffu;
      c = s >> 16u;
      k = k + 1u;
    }
  }

  var finalCarry = 0u;
  for (var i = 0u; i < 16u; i = i + 1u) {
    let s = acc[i] + finalCarry;
    acc[i] = s & 0xffffu;
    finalCarry = s >> 16u;
  }
  finalCarry = finalCarry + acc[16u] + (acc[17u] << 16u);
  if (finalCarry != 0u) {
    var addC = finalCarry * 977u;
    for (var i = 0u; i < 16u; i = i + 1u) {
      var extra = addC;
      if (i == 2u) { extra = extra + finalCarry; }
      let s = acc[i] + (extra & 0xffffu);
      acc[i] = s & 0xffffu;
      addC = (extra >> 16u) + (s >> 16u);
    }
  }

  var r: array<u32, 16>;
  for (var i = 0u; i < 16u; i = i + 1u) { r[i] = acc[i]; }
  if (fe_gte_p(r)) {
    r = fe_sub(r, array<u32, 16>(
      p_limb(0u), p_limb(1u), p_limb(2u), p_limb(3u),
      p_limb(4u), p_limb(5u), p_limb(6u), p_limb(7u),
      p_limb(8u), p_limb(9u), p_limb(10u), p_limb(11u),
      p_limb(12u), p_limb(13u), p_limb(14u), p_limb(15u)
    ));
  }
  return r;
}

fn fe_sqr(a: array<u32, 16>) -> array<u32, 16> {
  return fe_mul(a, a);
}

fn fe_inv(x: array<u32, 16>) -> array<u32, 16> {
  let x2 = fe_mul(fe_sqr(x), x);
  let x3 = fe_mul(fe_sqr(x2), x);
  var t = x3;
  for (var i = 0u; i < 3u; i = i + 1u) { t = fe_sqr(t); }
  let x6 = fe_mul(t, x3);
  t = x6;
  for (var i = 0u; i < 3u; i = i + 1u) { t = fe_sqr(t); }
  let x9 = fe_mul(t, x3);
  t = x9;
  for (var i = 0u; i < 2u; i = i + 1u) { t = fe_sqr(t); }
  let x11 = fe_mul(t, x2);
  t = x11;
  for (var i = 0u; i < 11u; i = i + 1u) { t = fe_sqr(t); }
  let x22 = fe_mul(t, x11);
  t = x22;
  for (var i = 0u; i < 22u; i = i + 1u) { t = fe_sqr(t); }
  let x44 = fe_mul(t, x22);
  t = x44;
  for (var i = 0u; i < 44u; i = i + 1u) { t = fe_sqr(t); }
  let x88 = fe_mul(t, x44);
  t = x88;
  for (var i = 0u; i < 88u; i = i + 1u) { t = fe_sqr(t); }
  let x176 = fe_mul(t, x88);
  t = x176;
  for (var i = 0u; i < 44u; i = i + 1u) { t = fe_sqr(t); }
  let x220 = fe_mul(t, x44);
  t = x220;
  for (var i = 0u; i < 3u; i = i + 1u) { t = fe_sqr(t); }
  let x223 = fe_mul(t, x3);

  t = x223;
  for (var i = 0u; i < 23u; i = i + 1u) { t = fe_sqr(t); }
  t = fe_mul(t, x22);
  for (var i = 0u; i < 5u; i = i + 1u) { t = fe_sqr(t); }
  t = fe_mul(t, x);
  for (var i = 0u; i < 3u; i = i + 1u) { t = fe_sqr(t); }
  t = fe_mul(t, x2);
  for (var i = 0u; i < 2u; i = i + 1u) { t = fe_sqr(t); }
  return fe_mul(t, x);
}

fn point_double_affine(px: array<u32, 16>, py: array<u32, 16>) -> ThreadPoint {
  let x2 = fe_sqr(px);
  let threeX2 = fe_add(fe_add(x2, x2), x2);
  let twoY = fe_add(py, py);
  let lam = fe_mul(threeX2, fe_inv(twoY));
  let x3 = fe_sub(fe_sub(fe_sqr(lam), px), px);
  let y3 = fe_sub(fe_mul(lam, fe_sub(px, x3)), py);
  var out: ThreadPoint;
  out.x = x3;
  out.y = y3;
  return out;
}

fn rotr32(x: u32, n: u32) -> u32 {
  return (x >> n) | (x << (32u - n));
}

fn rotl32(x: u32, n: u32) -> u32 {
  return (x << n) | (x >> (32u - n));
}

fn swap32(x: u32) -> u32 {
  return ((x & 0xffu) << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | ((x >> 24u) & 0xffu);
}

fn check_hash160(x: array<u32, 16>, y: array<u32, 16>) -> bool {
  var w: array<u32, 16>;
  let prefix = select(0x03u, 0x02u, (y[0] & 1u) == 0u);
  w[0] = (prefix << 24u) | ((x[15] & 0xffffu) << 8u) | ((x[14] >> 8u) & 0xffu);
  w[1] = ((x[14] & 0xffu) << 24u) | ((x[13] & 0xffffu) << 8u) | ((x[12] >> 8u) & 0xffu);
  w[2] = ((x[12] & 0xffu) << 24u) | ((x[11] & 0xffffu) << 8u) | ((x[10] >> 8u) & 0xffu);
  w[3] = ((x[10] & 0xffu) << 24u) | ((x[9] & 0xffffu) << 8u) | ((x[8] >> 8u) & 0xffu);
  w[4] = ((x[8] & 0xffu) << 24u) | ((x[7] & 0xffffu) << 8u) | ((x[6] >> 8u) & 0xffu);
  w[5] = ((x[6] & 0xffu) << 24u) | ((x[5] & 0xffffu) << 8u) | ((x[4] >> 8u) & 0xffu);
  w[6] = ((x[4] & 0xffu) << 24u) | ((x[3] & 0xffffu) << 8u) | ((x[2] >> 8u) & 0xffu);
  w[7] = ((x[2] & 0xffu) << 24u) | ((x[1] & 0xffffu) << 8u) | ((x[0] >> 8u) & 0xffu);
  w[8] = ((x[0] & 0xffu) << 24u) | 0x00800000u;
  w[9] = 0u; w[10] = 0u; w[11] = 0u; w[12] = 0u; w[13] = 0u; w[14] = 0u; w[15] = 264u;

  var a = 0x6a09e667u; var b = 0xbb67ae85u; var c = 0x3c6ef372u; var d = 0xa54ff53au;
  var e = 0x510e527fu; var f = 0x9b05688cu; var g = 0x1f83d9abu; var h = 0x5be0cd19u;

  for (var i = 0u; i < 64u; i = i + 1u) {
    let slot = i & 15u;
    if (i >= 16u) {
      let w15 = w[(i - 15u) & 15u];
      let w2 = w[(i - 2u) & 15u];
      let s0 = rotr32(w15, 7u) ^ rotr32(w15, 18u) ^ (w15 >> 3u);
      let s1 = rotr32(w2, 17u) ^ rotr32(w2, 19u) ^ (w2 >> 10u);
      w[slot] = w[slot] + s0 + w[(i - 7u) & 15u] + s1;
    }
    let S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
    let ch = (e & f) ^ ((~e) & g);
    let temp1 = h + S1 + ch + SHA_K[i] + w[slot];
    let S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
    let maj = (a & b) ^ (a & c) ^ (b & c);
    let temp2 = S0 + maj;
    h = g; g = f; f = e; e = d + temp1;
    d = c; c = b; b = a; a = temp1 + temp2;
  }

  var m: array<u32, 16>;
  m[0] = swap32(0x6a09e667u + a); m[1] = swap32(0xbb67ae85u + b);
  m[2] = swap32(0x3c6ef372u + c); m[3] = swap32(0xa54ff53au + d);
  m[4] = swap32(0x510e527fu + e); m[5] = swap32(0x9b05688cu + f);
  m[6] = swap32(0x1f83d9abu + g); m[7] = swap32(0x5be0cd19u + h);
  m[8] = 0x80u; m[9] = 0u; m[10] = 0u; m[11] = 0u; m[12] = 0u; m[13] = 0u; m[14] = 256u; m[15] = 0u;

  var al = 0x67452301u; var bl = 0xefcdab89u; var cl = 0x98badcfeu; var dl = 0x10325476u; var el = 0xc3d2e1f0u;
  var ar = al; var br = bl; var cr = cl; var dr = dl; var er = el;

  for (var j = 0u; j < 78u; j = j + 1u) {
    var fl: u32; var kl: u32; var fr: u32; var kr: u32;
    if (j < 16u) {
      fl = bl ^ cl ^ dl; kl = 0x00000000u;
      fr = br ^ (cr | (~dr)); kr = 0x50a28be6u;
    } else if (j < 32u) {
      fl = (bl & cl) | ((~bl) & dl); kl = 0x5a827999u;
      fr = (br & dr) | (cr & (~dr)); kr = 0x5c4dd124u;
    } else if (j < 48u) {
      fl = (bl | (~cl)) ^ dl; kl = 0x6ed9eba1u;
      fr = (br | (~cr)) ^ dr; kr = 0x6d703ef3u;
    } else if (j < 64u) {
      fl = (bl & dl) | (cl & (~dl)); kl = 0x8f1bbcdcu;
      fr = (br & cr) | ((~br) & dr); kr = 0x7a6d76e9u;
    } else {
      fl = bl ^ (cl | (~dl)); kl = 0xa953fd4eu;
      fr = br ^ cr ^ dr; kr = 0x00000000u;
    }

    let tl = rotl32(al + fl + m[RMD_R1[j]] + kl, RMD_S1[j]) + el;
    al = el; el = dl; dl = rotl32(cl, 10u); cl = bl; bl = tl;

    let tr = rotl32(ar + fr + m[RMD_R2[j]] + kr, RMD_S2[j]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10u); cr = br; br = tr;
  }

  // Round 78 Left only -> allows early exit on h0 = 0xefcdab89u + bl_78 + rotl32(br_77, 10u)!
  {
    let fl78 = bl ^ (cl | (~dl));
    let tl78 = rotl32(al + fl78 + m[RMD_R1[78u]] + 0xa953fd4eu, RMD_S1[78u]) + el;
    al = el; el = dl; dl = rotl32(cl, 10u); cl = bl; bl = tl78;
  }

  let h0 = 0xefcdab89u + bl + rotl32(br, 10u);
  if (h0 != params.target0) {
    return false;
  }

  // Complete remaining 3 half-rounds only on 1-in-4B match
  {
    let fr78 = br ^ cr ^ dr;
    let tr78 = rotl32(ar + fr78 + m[RMD_R2[78u]], RMD_S2[78u]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10u); cr = br; br = tr78;

    let fl79 = bl ^ (cl | (~dl));
    let tl79 = rotl32(al + fl79 + m[RMD_R1[79u]] + 0xa953fd4eu, RMD_S1[79u]) + el;
    al = el; el = dl; dl = rotl32(cl, 10u); cl = bl; bl = tl79;

    let fr79 = br ^ cr ^ dr;
    let tr79 = rotl32(ar + fr79 + m[RMD_R2[79u]], RMD_S2[79u]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10u); cr = br; br = tr79;
  }

  let h1 = 0x98badcfeu + dl + er;
  let h2 = 0x10325476u + el + ar;
  let h3 = 0xc3d2e1f0u + al + br;
  let h4 = 0x67452301u + bl + cr;

  return h1 == params.target1 &&
         h2 == params.target2 &&
         h3 == params.target3 &&
         h4 == params.target4;
}

@compute @workgroup_size(64)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) lid_vec: vec3<u32>
) {
  let tid = gid.x;
  let lid = lid_vec.x;
  let isActive = tid < params.threadCount;

  var pt: ThreadPoint;
  if (isActive) {
    pt = points[tid];
  } else {
    pt.x = fe_one();
    pt.y = fe_one();
  }

  for (var step = 0u; step < params.keysPerThread; step = step + 1u) {
    if (isActive && check_hash160(pt.x, pt.y)) {
      let prev = atomicCompareExchangeWeak(&result.found, 0u, 1u);
      if (prev.exchanged) {
        result.threadIdx = tid;
        result.keyOffset = step;
      }
    }

    let isLastStep = (step + 1u) == params.keysPerThread;
    let targetX = select(params.gx, params.strideX, isLastStep);
    let targetY = select(params.gy, params.strideY, isLastStep);

    let rawDx = fe_sub(targetX, pt.x);
    let dxZero = fe_is_zero(rawDx);
    let safeDx = select(rawDx, fe_one(), dxZero);

    wg_pref[lid] = safeDx;
    wg_suff[lid] = safeDx;
    workgroupBarrier();

    // Fused Hillis-Steele prefix & suffix scan (halves barrier stalls!)
    for (var off = 1u; off < 64u; off = off << 1u) {
      var leftVal = fe_one();
      var rightVal = fe_one();
      if (lid >= off) {
        leftVal = wg_pref[lid - off];
      }
      if (lid + off < 64u) {
        rightVal = wg_suff[lid + off];
      }
      workgroupBarrier();
      if (lid >= off) {
        wg_pref[lid] = fe_mul(leftVal, wg_pref[lid]);
      }
      if (lid + off < 64u) {
        wg_suff[lid] = fe_mul(wg_suff[lid], rightVal);
      }
      workgroupBarrier();
    }

    if (lid == 63u) {
      wg_total_inv = fe_inv(wg_pref[63u]);
    }
    workgroupBarrier();

    if (isActive) {
      if (dxZero) {
        pt = point_double_affine(pt.x, pt.y);
      } else {
        var invDx = wg_total_inv;
        if (lid > 0u) {
          invDx = fe_mul(invDx, wg_pref[lid - 1u]);
        }
        if (lid + 1u < 64u) {
          invDx = fe_mul(invDx, wg_suff[lid + 1u]);
        }
        let dy = fe_sub(targetY, pt.y);
        let lambda = fe_mul(dy, invDx);
        let x3 = fe_sub(fe_sub(fe_sqr(lambda), pt.x), targetX);
        let y3 = fe_sub(fe_mul(lambda, fe_sub(pt.x, x3)), pt.y);
        pt.x = x3;
        pt.y = y3;
      }
    }
  }

  if (isActive) {
    points[tid] = pt;
  }
}
`;

export const GPU_THREAD_COUNT = 2048;
export const GPU_KEYS_PER_THREAD = 16;

export interface WebGpuSessionHandle {
  threadCount: number;
  keysPerThread: number;
  batchSpan: number;
  resetStartKey: (newStartKey: bigint) => void;
  dispatchBatch: (
    baseStartKey: bigint
  ) => Promise<{ checked: number; matchedKey: bigint | null }>;
  destroy: () => void;
}

const cachedStrideOffsets = new Map<number, { offX: bigint[]; offY: bigint[] }>();

function getStrideOffsetTable(strideStep: number, chunk: number): { offX: bigint[]; offY: bigint[] } {
  const existing = cachedStrideOffsets.get(strideStep);
  if (existing && existing.offX.length > chunk) {
    return existing;
  }
  const offX = new Array<bigint>(chunk + 1);
  const offY = new Array<bigint>(chunk + 1);
  const stepPt = GENERATOR.multiply(BigInt(strideStep));
  const stepAff = stepPt.toAffine();
  offX[1] = stepAff.x;
  offY[1] = stepAff.y;
  let offPt = stepPt;
  for (let j = 2; j <= chunk; j++) {
    offPt = offPt.add(stepPt);
    const aff = offPt.toAffine();
    offX[j] = aff.x;
    offY[j] = aff.y;
  }
  const table = { offX, offY };
  cachedStrideOffsets.set(strideStep, table);
  return table;
}

/**
 * Rapidly generates `count` consecutive stride-spaced affine points:
 *   P(startKey + i * strideStep) for i = 0 .. count-1
 * using Montgomery batch inversion + cached stride offset tables.
 */
function buildThreadInitialPoints(
  startKey: bigint,
  count: number,
  strideStep: number,
  outBuf?: Uint32Array
): Uint32Array {
  const out = outBuf ?? new Uint32Array(count * 32);
  const p0 = GENERATOR.multiply(startKey).toAffine();
  out.set(bigintToU16Limbs(p0.x), 0);
  out.set(bigintToU16Limbs(p0.y), 16);
  if (count <= 1) return out;

  const xs = new Array<bigint>(count);
  const ys = new Array<bigint>(count);
  xs[0] = p0.x;
  ys[0] = p0.y;

  const chunk = Math.min(256, count - 1);
  const { offX, offY } = getStrideOffsetTable(strideStep, chunk);

  const dx = new Array<bigint>(chunk + 1);
  const pref = new Array<bigint>(chunk + 1);

  let filled = 1;
  while (filled < count) {
    const baseIdx = filled - 1;
    const bx = xs[baseIdx];
    const by = ys[baseIdx];
    const take = Math.min(chunk, count - filled);

    let running = 1n;
    for (let j = 1; j <= take; j++) {
      const diff = modP(offX[j] - bx);
      dx[j] = diff === 0n ? 1n : diff;
      running = modP(running * dx[j]);
      pref[j] = running;
    }

    let inv = invertModP(pref[take]);
    for (let j = take; j >= 1; j--) {
      const invDx = j > 1 ? modP(inv * pref[j - 1]) : inv;
      inv = modP(inv * dx[j]);
      const diff = modP(offX[j] - bx);
      if (diff === 0n) {
        const fb = GENERATOR.multiply(startKey + BigInt((baseIdx + j) * strideStep)).toAffine();
        xs[baseIdx + j] = fb.x;
        ys[baseIdx + j] = fb.y;
      } else {
        const ox = offX[j];
        const oy = offY[j];
        const lam = modP((oy - by) * invDx);
        const x3 = modP(lam * lam - bx - ox);
        const y3 = modP(lam * (bx - x3) - by);
        xs[baseIdx + j] = x3;
        ys[baseIdx + j] = y3;
      }
      out.set(bigintToU16Limbs(xs[baseIdx + j]), (baseIdx + j) * 32);
      out.set(bigintToU16Limbs(ys[baseIdx + j]), (baseIdx + j) * 32 + 16);
    }
    filled += take;
  }

  return out;
}

/**
 * Creates a reusable GPU-accelerated compute runner using fused workgroup-batched
 * Montgomery inversion. Supports zero-recreation `resetStartKey()` across jumps/blocks.
 */
export async function createWebGpuSession(
  startKey: bigint,
  targetHash160: Uint8Array
): Promise<WebGpuSessionHandle | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const navGpu = (navigator as any).gpu;
    if (!navGpu) return null;
    const adapter = await navGpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const device = await adapter.requestDevice();

    const dispatchCfg = selectWebGpuDispatchConfig(
      adapter.limits?.maxStorageBufferBindingSize,
      adapter.limits?.maxComputeWorkgroupStorageSize
    );
    const threadCount = dispatchCfg.threadCount;
    const keysPerThread = dispatchCfg.keysPerThread;
    const batchSpan = threadCount * keysPerThread;

    const module = device.createShaderModule({ code: SECP256K1_WGSL_SHADER });
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });

    const targetWords = hash20ToLittleEndianU32Words(targetHash160);
    const gAff = GENERATOR.toAffine();
    const strideAdvance = BigInt(batchSpan - (keysPerThread - 1));
    const strideAff = GENERATOR.multiply(strideAdvance).toAffine();

    const uniformData = new Uint32Array(72);
    uniformData[0] = keysPerThread;
    uniformData[1] = threadCount;
    uniformData[2] = targetWords[0];
    uniformData[3] = targetWords[1];
    uniformData[4] = targetWords[2];
    uniformData[5] = targetWords[3];
    uniformData[6] = targetWords[4];
    uniformData.set(bigintToU16Limbs(gAff.x), 8);
    uniformData.set(bigintToU16Limbs(gAff.y), 24);
    uniformData.set(bigintToU16Limbs(strideAff.x), 40);
    uniformData.set(bigintToU16Limbs(strideAff.y), 56);

    const GPUBufferUsage = (globalThis as unknown as { GPUBufferUsage: Record<string, number> })
      .GPUBufferUsage;
    const GPUMapMode = (globalThis as unknown as { GPUMapMode: Record<string, number> }).GPUMapMode;

    const uniformBuffer = device.createBuffer({
      size: uniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniformBuffer, 0, uniformData);

    const pointsData = buildThreadInitialPoints(startKey, threadCount, keysPerThread);
    const pointsBuffer = device.createBuffer({
      size: pointsData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(pointsBuffer, 0, pointsData);

    const resultBuffer = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const stagingBuffer = device.createBuffer({
      size: 16,
      usage: GPUMapMode ? (GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST) : 9,
    });

    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: pointsBuffer } },
        { binding: 2, resource: { buffer: resultBuffer } },
      ],
    });

    const zeroResult = new Uint32Array(4);
    const workgroups = Math.ceil(threadCount / 64);

    return {
      threadCount,
      keysPerThread,
      batchSpan,
      resetStartKey: (newStartKey: bigint) => {
        buildThreadInitialPoints(newStartKey, threadCount, keysPerThread, pointsData);
        device.queue.writeBuffer(pointsBuffer, 0, pointsData);
      },
      dispatchBatch: async (baseStartKey: bigint) => {
        device.queue.writeBuffer(resultBuffer, 0, zeroResult);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(workgroups);
        pass.end();
        encoder.copyBufferToBuffer(resultBuffer, 0, stagingBuffer, 0, 16);
        device.queue.submit([encoder.finish()]);

        await stagingBuffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint32Array(stagingBuffer.getMappedRange().slice(0));
        stagingBuffer.unmap();

        if (mapped[0] === 1) {
          const tid = mapped[1];
          const offset = mapped[2];
          return {
            checked: batchSpan,
            matchedKey: baseStartKey + BigInt(tid * keysPerThread + offset),
          };
        }
        return { checked: batchSpan, matchedKey: null };
      },
      destroy: () => {
        uniformBuffer.destroy();
        pointsBuffer.destroy();
        resultBuffer.destroy();
        stagingBuffer.destroy();
        device.destroy();
      },
    };
  } catch {
    return null;
  }
}
