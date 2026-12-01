import { GENERATOR } from './bitcoinAddressCodec';
import { SECP256K1_P } from './fastBatchEngine';
import { FuncBody, WasmModuleBuilder, WasmType } from './wasmBuilder';

/**
 * WebAssembly 9x29-bit Solinas secp256k1 + Symmetric (±i*G) Montgomery Batch +
 * 4-Way v128 SIMD (or scalar fallback) SHA-256 + RIPEMD-160 Kernel.
 */

export const WASM_SYMMETRIC_HALF = 512;
export const WASM_BATCH_KEYS = WASM_SYMMETRIC_HALF * 2 + 1; // 1025 keys per batch

const FE_BYTES = 72; // 9 x 64-bit limbs (l0..l7 < 2^29, l8 < 2^24)

// Fixed linear memory layout (9 WASM pages = 576 KB, fits in L2 cache)
const MEM_TARGET_WORDS = 0; // 5 x u32 (20 B)
const MEM_CENTER_X = 64; // 72 B
const MEM_CENTER_Y = 144; // 72 B
const MEM_STRIDE_X = 224; // 72 B
const MEM_STRIDE_Y = 304; // 72 B
const MEM_SCALAR_U64 = 384; // 32 B (4 x u64)
const MEM_TMP_A = 416; // 72 B
const MEM_TMP_B = 496; // 72 B
const MEM_TMP_C = 576; // 72 B
const MEM_HASH_WORDS = 656; // 4 lanes x 9 u32 words = 144 B -> transposed 9 x 16B v128 at 800..944
const MEM_HASH_V128 = 800; // 9 x 16 B = 144 B (800..944)
const MEM_SCRATCH_PT = 960; // 288 B (4 x 72B for affine/jacobian scratch)

const MEM_OFF_X_BASE = 0x1000; // 513 * 72 = 36,936 B (up to 0xA048)
const MEM_OFF_Y_BASE = 0xb000; // 513 * 72 = 36,936 B (up to 0x14048)
const MEM_NEG_Y_BASE = 0x15000; // 513 * 72 = 36,936 B (up to 0x1F048)
const MEM_DX_BASE = 0x20000; // 514 * 72 = 37,008 B (up to 0x29090)
const MEM_PREF_BASE = 0x2a000; // 514 * 72 = 37,008 B (up to 0x33090)
const MEM_ZMASK_BASE = 0x34000; // 514 bytes
const MEM_GWIN_BASE = 0x35000; // 64 * 16 * 144 = 147,456 B (up to 0x59000)

const M29 = 0x1fffffffn;
const M24 = 0x00ffffffn;

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const RMD_R1 = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
  3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
  1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
  4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
];

const RMD_R2 = [
  5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
  6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
  15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
  8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
  12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
];

const RMD_S1 = [
  11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
  7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
  11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
  11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
  9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
];

const RMD_S2 = [
  8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
  9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
  9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
  15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
  8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
];

export function writeFeToMem(memU64: BigUint64Array, byteOffset: number, value: bigint): void {
  const idx = byteOffset >> 3;
  let v = value % SECP256K1_P;
  if (v < 0n) v += SECP256K1_P;
  for (let i = 0; i < 8; i++) {
    memU64[idx + i] = v & M29;
    v >>= 29n;
  }
  memU64[idx + 8] = v & M24;
}

export function readFeFromMem(memU64: BigUint64Array, byteOffset: number): bigint {
  const idx = byteOffset >> 3;
  let v = 0n;
  for (let i = 8; i >= 0; i--) {
    v = (v << 29n) | memU64[idx + i];
  }
  return v % SECP256K1_P;
}

// --- WASM Codegen Helpers for 9x29-bit Field Arithmetic ---

function loadFe(f: FuncBody, ptrLocal: number, limbs: number[]): void {
  for (let i = 0; i < 9; i++) {
    f.get(ptrLocal).i64Load(i * 8).set(limbs[i]);
  }
}

function storeFe(f: FuncBody, ptrLocal: number, limbs: number[]): void {
  for (let i = 0; i < 9; i++) {
    f.get(ptrLocal).get(limbs[i]).i64Store(i * 8);
  }
}

function emitNormalizeCarryAndFold256(f: FuncBody, r: number[], tmpHi: number): void {
  // Propagate carries r[0..8], assuming r[8] might exceed 2^24
  for (let i = 0; i < 8; i++) {
    f.get(r[i + 1]).get(r[i]).i64Const(29n).i64ShrU().i64Add().set(r[i + 1]);
    f.get(r[i]).i64Const(M29).i64And().set(r[i]);
  }

  // If r[8] >= 2^24, fold hi = r[8] >> 24 via 2^256 ≡ 8*2^29 + 977 (mod p)
  f.get(r[8]).i64Const(24n).i64ShrU().tee(tmpHi);
  f.i64Const(0n).i64Ne().if_();
  {
    f.get(r[8]).i64Const(M24).i64And().set(r[8]);
    f.get(r[0]).get(tmpHi).i64Const(977n).i64Mul().i64Add().set(r[0]);
    f.get(r[1]).get(tmpHi).i64Const(3n).i64Shl().i64Add().set(r[1]);
    for (let i = 0; i < 8; i++) {
      f.get(r[i + 1]).get(r[i]).i64Const(29n).i64ShrU().i64Add().set(r[i + 1]);
      f.get(r[i]).i64Const(M29).i64And().set(r[i]);
    }
    // Second rare wrap if r was right near 2^256 - 1
    f.get(r[8]).i64Const(24n).i64ShrU().tee(tmpHi);
    f.i64Const(0n).i64Ne().if_();
    {
      f.get(r[8]).i64Const(M24).i64And().set(r[8]);
      f.get(r[0]).get(tmpHi).i64Const(977n).i64Mul().i64Add().set(r[0]);
      f.get(r[1]).get(tmpHi).i64Const(3n).i64Shl().i64Add().set(r[1]);
      for (let i = 0; i < 8; i++) {
        f.get(r[i + 1]).get(r[i]).i64Const(29n).i64ShrU().i64Add().set(r[i + 1]);
        f.get(r[i]).i64Const(M29).i64And().set(r[i]);
      }
    }
    f.end();
  }
  f.end();
}

function buildFeAdd(mb: WasmModuleBuilder): number {
  // fe_add(outPtr, aPtr, bPtr)
  return mb.defineFunction([WasmType.I32, WasmType.I32, WasmType.I32], [], (f) => {
    const outPtr = 0;
    const aPtr = 1;
    const bPtr = 2;
    const r = f.addLocals(9, WasmType.I64);
    const tmpHi = f.addLocal(WasmType.I64);

    for (let i = 0; i < 9; i++) {
      f.get(aPtr).i64Load(i * 8).get(bPtr).i64Load(i * 8).i64Add().set(r[i]);
    }
    emitNormalizeCarryAndFold256(f, r, tmpHi);
    storeFe(f, outPtr, r);
  }, 'fe_add');
}

function buildFeSub(mb: WasmModuleBuilder): number {
  // fe_sub(outPtr, aPtr, bPtr): computes 2*p + a - b (always > 0) and folds
  const twoP = [
    0x3ffff85en,
    0x3fffffeen,
    0x3ffffffen,
    0x3ffffffen,
    0x3ffffffen,
    0x3ffffffen,
    0x3ffffffen,
    0x3ffffffen,
    0x01fffffen,
  ];
  return mb.defineFunction([WasmType.I32, WasmType.I32, WasmType.I32], [], (f) => {
    const outPtr = 0;
    const aPtr = 1;
    const bPtr = 2;
    const r = f.addLocals(9, WasmType.I64);
    const tmpHi = f.addLocal(WasmType.I64);

    for (let i = 0; i < 9; i++) {
      f.get(aPtr).i64Load(i * 8)
        .i64Const(twoP[i])
        .i64Add()
        .get(bPtr).i64Load(i * 8)
        .i64Sub()
        .set(r[i]);
    }
    emitNormalizeCarryAndFold256(f, r, tmpHi);
    storeFe(f, outPtr, r);
  }, 'fe_sub');
}

function buildFeMul(mb: WasmModuleBuilder): number {
  // fe_mul(outPtr, aPtr, bPtr)
  return mb.defineFunction([WasmType.I32, WasmType.I32, WasmType.I32], [], (f) => {
    const outPtr = 0;
    const aPtr = 1;
    const bPtr = 2;
    const a = f.addLocals(9, WasmType.I64);
    const b = f.addLocals(9, WasmType.I64);
    const c = f.addLocals(18, WasmType.I64);
    const r = f.addLocals(10, WasmType.I64);
    const acc = f.addLocal(WasmType.I64);
    const tmpHi = f.addLocal(WasmType.I64);

    loadFe(f, aPtr, a);
    loadFe(f, bPtr, b);

    // Schoolbook 9x9 -> 17 columns with progressive carry propagation (max 9 terms < 2^61.2 < 2^64)
    f.i64Const(0n).set(acc);
    for (let k = 0; k <= 16; k++) {
      const iMin = Math.max(0, k - 8);
      const iMax = Math.min(8, k);
      for (let i = iMin; i <= iMax; i++) {
        const j = k - i;
        f.get(acc).get(a[i]).get(b[j]).i64Mul().i64Add().set(acc);
      }
      f.get(acc).i64Const(M29).i64And().set(c[k]);
      f.get(acc).i64Const(29n).i64ShrU().set(acc);
    }
    f.get(acc).set(c[17]);

    // Initialize r[0..8] = c[0..8], r[9] = 0
    for (let i = 0; i < 9; i++) f.get(c[i]).set(r[i]);
    f.i64Const(0n).set(r[9]);

    // Fold c[9..17] using 2^261 ≡ 256*2^29 + 31264 (mod p)
    for (let k = 0; k < 9; k++) {
      f.get(c[9 + k]).tee(tmpHi);
      f.i64Const(0n).i64Ne().if_();
      {
        f.get(r[k]).get(tmpHi).i64Const(31264n).i64Mul().i64Add().set(r[k]);
        f.get(r[k + 1]).get(tmpHi).i64Const(8n).i64Shl().i64Add().set(r[k + 1]);
      }
      f.end();
    }

    // Carry propagate r[0..9]
    for (let i = 0; i < 9; i++) {
      f.get(r[i + 1]).get(r[i]).i64Const(29n).i64ShrU().i64Add().set(r[i + 1]);
      f.get(r[i]).i64Const(M29).i64And().set(r[i]);
    }

    // Fold at bit 256: hi = (r[8] >> 24) + (r[9] << 5)
    f.get(r[8]).i64Const(24n).i64ShrU()
      .get(r[9]).i64Const(5n).i64Shl()
      .i64Add()
      .set(tmpHi);
    f.get(r[8]).i64Const(M24).i64And().set(r[8]);

    f.get(tmpHi).i64Const(0n).i64Ne().if_();
    {
      f.get(r[0]).get(tmpHi).i64Const(977n).i64Mul().i64Add().set(r[0]);
      f.get(r[1]).get(tmpHi).i64Const(3n).i64Shl().i64Add().set(r[1]);
      emitNormalizeCarryAndFold256(f, r, tmpHi);
    }
    f.end();

    storeFe(f, outPtr, r);
  }, 'fe_mul');
}

function buildFeSqr(mb: WasmModuleBuilder): number {
  // fe_sqr(outPtr, aPtr): symmetric squaring (45 muls instead of 81)
  return mb.defineFunction([WasmType.I32, WasmType.I32], [], (f) => {
    const outPtr = 0;
    const aPtr = 1;
    const a = f.addLocals(9, WasmType.I64);
    const c = f.addLocals(18, WasmType.I64);
    const r = f.addLocals(10, WasmType.I64);
    const acc = f.addLocal(WasmType.I64);
    const cross = f.addLocal(WasmType.I64);
    const tmpHi = f.addLocal(WasmType.I64);

    loadFe(f, aPtr, a);

    f.i64Const(0n).set(acc);
    for (let k = 0; k <= 16; k++) {
      f.i64Const(0n).set(cross);
      const iMin = Math.max(0, k - 8);
      const iMax = Math.min(8, k);
      let hasCross = false;
      for (let i = iMin; i <= iMax; i++) {
        const j = k - i;
        if (i < j) {
          f.get(cross).get(a[i]).get(a[j]).i64Mul().i64Add().set(cross);
          hasCross = true;
        }
      }
      if (hasCross) {
        f.get(acc).get(cross).i64Const(1n).i64Shl().i64Add().set(acc);
      }
      if ((k & 1) === 0) {
        const d = k >> 1;
        f.get(acc).get(a[d]).get(a[d]).i64Mul().i64Add().set(acc);
      }
      f.get(acc).i64Const(M29).i64And().set(c[k]);
      f.get(acc).i64Const(29n).i64ShrU().set(acc);
    }
    f.get(acc).set(c[17]);

    for (let i = 0; i < 9; i++) f.get(c[i]).set(r[i]);
    f.i64Const(0n).set(r[9]);

    for (let k = 0; k < 9; k++) {
      f.get(c[9 + k]).tee(tmpHi);
      f.i64Const(0n).i64Ne().if_();
      {
        f.get(r[k]).get(tmpHi).i64Const(31264n).i64Mul().i64Add().set(r[k]);
        f.get(r[k + 1]).get(tmpHi).i64Const(8n).i64Shl().i64Add().set(r[k + 1]);
      }
      f.end();
    }

    for (let i = 0; i < 9; i++) {
      f.get(r[i + 1]).get(r[i]).i64Const(29n).i64ShrU().i64Add().set(r[i + 1]);
      f.get(r[i]).i64Const(M29).i64And().set(r[i]);
    }

    f.get(r[8]).i64Const(24n).i64ShrU()
      .get(r[9]).i64Const(5n).i64Shl()
      .i64Add()
      .set(tmpHi);
    f.get(r[8]).i64Const(M24).i64And().set(r[8]);

    f.get(tmpHi).i64Const(0n).i64Ne().if_();
    {
      f.get(r[0]).get(tmpHi).i64Const(977n).i64Mul().i64Add().set(r[0]);
      f.get(r[1]).get(tmpHi).i64Const(3n).i64Shl().i64Add().set(r[1]);
      emitNormalizeCarryAndFold256(f, r, tmpHi);
    }
    f.end();

    storeFe(f, outPtr, r);
  }, 'fe_sqr');
}

function buildFeNormalizeP(mb: WasmModuleBuilder): number {
  // fe_normalize_p(ptr): reduces [0, 2^256) strictly into [0, p) in-place
  return mb.defineFunction([WasmType.I32], [], (f) => {
    const ptr = 0;
    const l = f.addLocals(9, WasmType.I64);
    const t = f.addLocals(9, WasmType.I64);
    const c = f.addLocal(WasmType.I64);

    loadFe(f, ptr, l);

    // Compute t = l + (2^32 + 977)
    f.get(l[0]).i64Const(977n).i64Add().tee(c);
    f.i64Const(M29).i64And().set(t[0]);
    f.get(c).i64Const(29n).i64ShrU().set(c);

    f.get(l[1]).i64Const(8n).i64Add().get(c).i64Add().tee(c);
    f.i64Const(M29).i64And().set(t[1]);
    f.get(c).i64Const(29n).i64ShrU().set(c);

    for (let i = 2; i < 8; i++) {
      f.get(l[i]).get(c).i64Add().tee(c);
      f.i64Const(M29).i64And().set(t[i]);
      f.get(c).i64Const(29n).i64ShrU().set(c);
    }
    f.get(l[8]).get(c).i64Add().set(t[8]);

    // If t[8] >= 2^24, then l >= p -> store t with t[8] &= M24
    f.get(t[8]).i64Const(24n).i64ShrU().i64Const(0n).i64Ne().if_();
    {
      f.get(t[8]).i64Const(M24).i64And().set(t[8]);
      storeFe(f, ptr, t);
    }
    f.end();
  }, 'fe_normalize_p');
}

function buildFeIsZero(mb: WasmModuleBuilder, fnNorm: number): number {
  // fe_is_zero(ptr) -> i32 (1 if == 0 mod p)
  return mb.defineFunction([WasmType.I32], [WasmType.I32], (f) => {
    const ptr = 0;
    const acc = f.addLocal(WasmType.I64);
    f.get(ptr).call(fnNorm);
    f.get(ptr).i64Load(0).set(acc);
    for (let i = 1; i < 9; i++) {
      f.get(acc).get(ptr).i64Load(i * 8).i64Or().set(acc);
    }
    f.get(acc).i64Eqz();
  }, 'fe_is_zero');
}

function buildFeInv(mb: WasmModuleBuilder, fnMul: number, fnSqr: number): number {
  // fe_inv(outPtr, xPtr) via secp256k1 p-2 addition chain
  // Uses temporary stack slots in memory at MEM_SCRATCH_PT + 512.. (safe non-overlapping)
  const INV_BASE = 0x59000;
  const T_X2 = INV_BASE + 0 * FE_BYTES;
  const T_X3 = INV_BASE + 1 * FE_BYTES;
  const T_X6 = INV_BASE + 2 * FE_BYTES;
  const T_X9 = INV_BASE + 3 * FE_BYTES;
  const T_X11 = INV_BASE + 4 * FE_BYTES;
  const T_X22 = INV_BASE + 5 * FE_BYTES;
  const T_X44 = INV_BASE + 6 * FE_BYTES;
  const T_X88 = INV_BASE + 7 * FE_BYTES;
  const T_X176 = INV_BASE + 8 * FE_BYTES;
  const T_X220 = INV_BASE + 9 * FE_BYTES;
  const T_X223 = INV_BASE + 10 * FE_BYTES;
  const T_T = INV_BASE + 11 * FE_BYTES;

  return mb.defineFunction([WasmType.I32, WasmType.I32], [], (f) => {
    const outPtr = 0;
    const xPtr = 1;
    const i = f.addLocal(WasmType.I32);

    const sqrN = (src: number, dst: number, count: number) => {
      if (src !== dst) {
        f.i32Const(dst).i32Const(src).call(fnSqr);
        for (let k = 1; k < count; k++) {
          f.i32Const(dst).i32Const(dst).call(fnSqr);
        }
      } else {
        if (count <= 4) {
          for (let k = 0; k < count; k++) {
            f.i32Const(dst).i32Const(dst).call(fnSqr);
          }
        } else {
          f.i32Const(count).set(i);
          f.loop();
          f.i32Const(dst).i32Const(dst).call(fnSqr);
          f.get(i).i32Const(1).i32Sub().tee(i).i32Const(0).i32GtS().brIf(0);
          f.end();
        }
      }
    };

    // x2 = sqr(x) * x
    f.i32Const(T_T).get(xPtr).call(fnSqr);
    f.i32Const(T_X2).i32Const(T_T).get(xPtr).call(fnMul);
    // x3 = sqr(x2) * x
    f.i32Const(T_T).i32Const(T_X2).call(fnSqr);
    f.i32Const(T_X3).i32Const(T_T).get(xPtr).call(fnMul);
    // x6
    sqrN(T_X3, T_T, 3);
    f.i32Const(T_X6).i32Const(T_T).i32Const(T_X3).call(fnMul);
    // x9
    sqrN(T_X6, T_T, 3);
    f.i32Const(T_X9).i32Const(T_T).i32Const(T_X3).call(fnMul);
    // x11
    sqrN(T_X9, T_T, 2);
    f.i32Const(T_X11).i32Const(T_T).i32Const(T_X2).call(fnMul);
    // x22
    sqrN(T_X11, T_T, 11);
    f.i32Const(T_X22).i32Const(T_T).i32Const(T_X11).call(fnMul);
    // x44
    sqrN(T_X22, T_T, 22);
    f.i32Const(T_X44).i32Const(T_T).i32Const(T_X22).call(fnMul);
    // x88
    sqrN(T_X44, T_T, 44);
    f.i32Const(T_X88).i32Const(T_T).i32Const(T_X44).call(fnMul);
    // x176
    sqrN(T_X88, T_T, 88);
    f.i32Const(T_X176).i32Const(T_T).i32Const(T_X88).call(fnMul);
    // x220
    sqrN(T_X176, T_T, 44);
    f.i32Const(T_X220).i32Const(T_T).i32Const(T_X44).call(fnMul);
    // x223
    sqrN(T_X220, T_T, 3);
    f.i32Const(T_X223).i32Const(T_T).i32Const(T_X3).call(fnMul);

    // Tail: 23 sqr + x22, 5 sqr + x, 3 sqr + x2, 2 sqr + x
    sqrN(T_X223, T_T, 23);
    f.i32Const(T_T).i32Const(T_T).i32Const(T_X22).call(fnMul);
    sqrN(T_T, T_T, 5);
    f.i32Const(T_T).i32Const(T_T).get(xPtr).call(fnMul);
    sqrN(T_T, T_T, 3);
    f.i32Const(T_T).i32Const(T_T).i32Const(T_X2).call(fnMul);
    sqrN(T_T, T_T, 2);
    f.get(outPtr).i32Const(T_T).get(xPtr).call(fnMul);
  }, 'fe_inv');
}

function buildFeCopy(mb: WasmModuleBuilder): number {
  return mb.defineFunction([WasmType.I32, WasmType.I32], [], (f) => {
    for (let i = 0; i < 9; i++) {
      f.get(0).get(1).i64Load(i * 8).i64Store(i * 8);
    }
  });
}

function buildFeEq(mb: WasmModuleBuilder, fnNorm: number): number {
  return mb.defineFunction([WasmType.I32, WasmType.I32], [WasmType.I32], (f) => {
    const a = 0;
    const b = 1;
    const diff = f.addLocal(WasmType.I64);
    f.get(a).call(fnNorm);
    f.get(b).call(fnNorm);
    f.i64Const(0n).set(diff);
    for (let i = 0; i < 9; i++) {
      f.get(diff).get(a).i64Load(i * 8).get(b).i64Load(i * 8).i64Xor().i64Or().set(diff);
    }
    f.get(diff).i64Eqz();
  });
}

function buildEcMulG(
  mb: WasmModuleBuilder,
  fnAdd: number,
  fnSub: number,
  fnMul: number,
  fnSqr: number,
  fnInv: number,
  fnIsZero: number,
  fnEq: number,
  fnCopy: number
): number {
  // ec_mul_g(outXPtr, outYPtr) reading scalar from MEM_SCALAR_U64 (4 x u64 LE)
  // Uses Jacobian mixed addition (madd-2007-bl) with 4-bit G_WIN_BASE table + 1 single fe_inv!
  const J_BASE = 0x59800;
  const JX = J_BASE + 0 * FE_BYTES;
  const JY = J_BASE + 1 * FE_BYTES;
  const JZ = J_BASE + 2 * FE_BYTES;
  const T_U2 = J_BASE + 3 * FE_BYTES;
  const T_S2 = J_BASE + 4 * FE_BYTES;
  const T_H = J_BASE + 5 * FE_BYTES;
  const T_HH = J_BASE + 6 * FE_BYTES;
  const T_I = J_BASE + 7 * FE_BYTES;
  const T_J = J_BASE + 8 * FE_BYTES;
  const T_R = J_BASE + 9 * FE_BYTES;
  const T_V = J_BASE + 10 * FE_BYTES;
  const T_ZZ = J_BASE + 11 * FE_BYTES;
  const T_TMP = J_BASE + 12 * FE_BYTES;
  const T_TMP2 = J_BASE + 13 * FE_BYTES;

  return mb.defineFunction([WasmType.I32, WasmType.I32], [], (f) => {
    const outX = 0;
    const outY = 1;
    const isInf = f.addLocal(WasmType.I32);
    const w = f.addLocal(WasmType.I32);
    const limb = f.addLocal(WasmType.I64);
    const nib = f.addLocal(WasmType.I32);
    const ptPtr = f.addLocal(WasmType.I32);
    const qx = f.addLocal(WasmType.I32);
    const qy = f.addLocal(WasmType.I32);

    f.i32Const(1).set(isInf);
    f.i32Const(0).set(w);

    f.block();
    f.loop();
    {
      f.get(w).i32Const(64).i32GeU().brIf(1);

      // limb = scalar[w >> 4], nib = (limb >> ((w & 15) * 4)) & 0xf
      f.i32Const(MEM_SCALAR_U64)
        .get(w).i32Const(4).i32ShrU().i32Const(3).i32Shl().i32Add()
        .i64Load(0)
        .get(w).i32Const(15).i32And().i32Const(2).i32Shl().i64ExtendI32U()
        .i64ShrU()
        .i32WrapI64()
        .i32Const(15).i32And()
        .tee(nib);

      f.i32Const(0).i32Ne().if_();
      {
        // ptPtr = MEM_GWIN_BASE + (w * 16 + nib) * 144
        f.i32Const(MEM_GWIN_BASE)
          .get(w).i32Const(4).i32Shl().get(nib).i32Add().i32Const(144).i32Mul()
          .i32Add()
          .tee(ptPtr)
          .set(qx);
        f.get(ptPtr).i32Const(FE_BYTES).i32Add().set(qy);

        f.get(isInf).if_();
        {
          f.i32Const(JX).get(qx).call(fnCopy);
          f.i32Const(JY).get(qy).call(fnCopy);
          // JZ = 1
          f.i32Const(JZ).i64Const(1n).i64Store(0);
          for (let i = 1; i < 9; i++) f.i32Const(JZ).i64Const(0n).i64Store(i * 8);
          f.i32Const(0).set(isInf);
        }
        f.else_();
        {
          // Mixed Jacobian-Affine add (Z1=JZ, Q=(qx, qy)):
          // Z1Z1 = Z1^2
          f.i32Const(T_ZZ).i32Const(JZ).call(fnSqr);
          // U2 = qx * Z1Z1
          f.i32Const(T_U2).get(qx).i32Const(T_ZZ).call(fnMul);
          // S2 = qy * Z1 * Z1Z1
          f.i32Const(T_TMP).get(qy).i32Const(JZ).call(fnMul);
          f.i32Const(T_S2).i32Const(T_TMP).i32Const(T_ZZ).call(fnMul);
          // H = U2 - X1
          f.i32Const(T_H).i32Const(T_U2).i32Const(JX).call(fnSub);

          // Rare edge: H == 0 -> check R = S2 - Y1 (doubling vs infinity)
          f.i32Const(T_H).call(fnIsZero).if_();
          {
            f.i32Const(JY).i32Const(T_S2).call(fnEq);
            f.if_();
            {
              // Doubling in Jacobian: M = 3*X1^2, S = 4*X1*Y1^2, X3 = M^2 - 2*S ...
              f.i32Const(T_TMP).i32Const(JX).call(fnSqr); // X^2
              f.i32Const(T_TMP2).i32Const(T_TMP).i32Const(T_TMP).call(fnAdd);
              f.i32Const(T_R).i32Const(T_TMP2).i32Const(T_TMP).call(fnAdd); // M = 3*X^2
              f.i32Const(T_HH).i32Const(JY).call(fnSqr); // Y^2
              f.i32Const(T_TMP).i32Const(JX).i32Const(T_HH).call(fnMul); // X*Y^2
              f.i32Const(T_TMP).i32Const(T_TMP).i32Const(T_TMP).call(fnAdd); // 2*X*Y^2
              f.i32Const(T_V).i32Const(T_TMP).i32Const(T_TMP).call(fnAdd); // S = 4*X*Y^2
              f.i32Const(JX).i32Const(T_R).call(fnSqr);
              f.i32Const(JX).i32Const(JX).i32Const(T_V).call(fnSub);
              f.i32Const(JX).i32Const(JX).i32Const(T_V).call(fnSub); // X3
              f.i32Const(JZ).i32Const(JZ).i32Const(JY).call(fnMul);
              f.i32Const(JZ).i32Const(JZ).i32Const(JZ).call(fnAdd); // Z3 = 2*Y*Z
              f.i32Const(T_TMP).i32Const(T_V).i32Const(JX).call(fnSub); // S - X3
              f.i32Const(T_TMP).i32Const(T_R).i32Const(T_TMP).call(fnMul);
              f.i32Const(T_I).i32Const(T_HH).call(fnSqr); // Y^4
              f.i32Const(T_I).i32Const(T_I).i32Const(T_I).call(fnAdd);
              f.i32Const(T_I).i32Const(T_I).i32Const(T_I).call(fnAdd);
              f.i32Const(T_I).i32Const(T_I).i32Const(T_I).call(fnAdd); // 8*Y^4
              f.i32Const(JY).i32Const(T_TMP).i32Const(T_I).call(fnSub);
            }
            f.else_();
            {
              f.i32Const(1).set(isInf);
            }
            f.end();
          }
          f.else_();
          {
            // HH = H^2, I = 4*HH, J = H*I, r = 2*(S2 - Y1), V = X1*I
            f.i32Const(T_HH).i32Const(T_H).call(fnSqr);
            f.i32Const(T_I).i32Const(T_HH).i32Const(T_HH).call(fnAdd);
            f.i32Const(T_I).i32Const(T_I).i32Const(T_I).call(fnAdd);
            f.i32Const(T_J).i32Const(T_H).i32Const(T_I).call(fnMul);
            f.i32Const(T_TMP).i32Const(T_S2).i32Const(JY).call(fnSub);
            f.i32Const(T_R).i32Const(T_TMP).i32Const(T_TMP).call(fnAdd);
            f.i32Const(T_V).i32Const(JX).i32Const(T_I).call(fnMul);
            // X3 = r^2 - J - 2*V
            f.i32Const(JX).i32Const(T_R).call(fnSqr);
            f.i32Const(JX).i32Const(JX).i32Const(T_J).call(fnSub);
            f.i32Const(JX).i32Const(JX).i32Const(T_V).call(fnSub);
            f.i32Const(JX).i32Const(JX).i32Const(T_V).call(fnSub);
            // Y3 = r*(V - X3) - 2*Y1*J
            f.i32Const(T_TMP).i32Const(T_V).i32Const(JX).call(fnSub);
            f.i32Const(T_TMP).i32Const(T_R).i32Const(T_TMP).call(fnMul);
            f.i32Const(T_TMP2).i32Const(JY).i32Const(T_J).call(fnMul);
            f.i32Const(T_TMP2).i32Const(T_TMP2).i32Const(T_TMP2).call(fnAdd);
            f.i32Const(JY).i32Const(T_TMP).i32Const(T_TMP2).call(fnSub);
            // Z3 = (Z1 + H)^2 - Z1Z1 - HH
            f.i32Const(T_TMP).i32Const(JZ).i32Const(T_H).call(fnAdd);
            f.i32Const(JZ).i32Const(T_TMP).call(fnSqr);
            f.i32Const(JZ).i32Const(JZ).i32Const(T_ZZ).call(fnSub);
            f.i32Const(JZ).i32Const(JZ).i32Const(T_HH).call(fnSub);
          }
          f.end();
        }
        f.end();
      }
      f.end();

      f.get(w).i32Const(1).i32Add().set(w);
      f.br(0);
    }
    f.end();
    f.end();

    // Convert Jacobian (JX, JY, JZ) -> Affine (outX, outY) using 1 single fe_inv(JZ)
    f.i32Const(T_TMP).i32Const(JZ).call(fnInv); // invZ
    f.i32Const(T_ZZ).i32Const(T_TMP).call(fnSqr); // invZ^2
    f.get(outX).i32Const(JX).i32Const(T_ZZ).call(fnMul);
    f.i32Const(T_TMP).i32Const(T_TMP).i32Const(T_ZZ).call(fnMul); // invZ^3
    f.get(outY).i32Const(JY).i32Const(T_TMP).call(fnMul);
  }, 'ec_mul_g');
}

function buildEcDoubleAffine(
  mb: WasmModuleBuilder,
  fnAdd: number,
  fnSub: number,
  fnMul: number,
  fnSqr: number,
  fnInv: number
): number {
  // ec_double_affine(outX, outY, px, py)
  const D_BASE = 0x5A000;
  const T1 = D_BASE;
  const T2 = D_BASE + FE_BYTES;
  const LAM = D_BASE + 2 * FE_BYTES;
  const X3 = D_BASE + 3 * FE_BYTES;

  return mb.defineFunction(
    [WasmType.I32, WasmType.I32, WasmType.I32, WasmType.I32],
    [],
    (f) => {
      const [outX, outY, px, py] = [0, 1, 2, 3];
      f.i32Const(T1).get(px).call(fnSqr);
      f.i32Const(T2).i32Const(T1).i32Const(T1).call(fnAdd);
      f.i32Const(T1).i32Const(T2).i32Const(T1).call(fnAdd); // 3*x^2
      f.i32Const(T2).get(py).get(py).call(fnAdd); // 2*y
      f.i32Const(T2).i32Const(T2).call(fnInv);
      f.i32Const(LAM).i32Const(T1).i32Const(T2).call(fnMul);
      f.i32Const(X3).i32Const(LAM).call(fnSqr);
      f.i32Const(X3).i32Const(X3).get(px).call(fnSub);
      f.i32Const(X3).i32Const(X3).get(px).call(fnSub);
      f.i32Const(T1).get(px).i32Const(X3).call(fnSub);
      f.i32Const(T1).i32Const(LAM).i32Const(T1).call(fnMul);
      f.get(outY).i32Const(T1).get(py).call(fnSub);
      // Write outX last (in case outX === px)
      for (let i = 0; i < 9; i++) {
        f.get(outX).i32Const(X3).i64Load(i * 8).i64Store(i * 8);
      }
    }
  );
}

/**
 * Packs an affine point (xPtr, yPtr) into 9 big-endian SHA-256 u32 words at
 * MEM_HASH_WORDS + lane * 36.
 * Assumes xPtr is NOT yet guaranteed < p; normalizes xPtr and yPtr first.
 */
function buildPackPointToLane(mb: WasmModuleBuilder, fnNorm: number): number {
  return mb.defineFunction([WasmType.I32, WasmType.I32, WasmType.I32], [], (f) => {
    const lane = 0;
    const xPtr = 1;
    const yPtr = 2;
    const dst = f.addLocal(WasmType.I32);
    const x = f.addLocals(9, WasmType.I32);
    const prefix = f.addLocal(WasmType.I32);

    f.get(xPtr).call(fnNorm);
    f.get(yPtr).call(fnNorm);

    // prefix = (y[0] & 1) == 0 ? 0x02 : 0x03
    f.i32Const(0x02).i32Const(0x03)
      .get(yPtr).i64Load(0).i32WrapI64().i32Const(1).i32And().i32Eqz()
      .select()
      .set(prefix);

    for (let i = 0; i < 9; i++) {
      f.get(xPtr).i64Load(i * 8).i32WrapI64().set(x[i]);
    }

    f.i32Const(MEM_HASH_WORDS).get(lane).i32Const(36).i32Mul().i32Add().set(dst);

    // w[0] = (prefix << 24) | x8
    f.get(dst).get(prefix).i32Const(24).i32Shl().get(x[8]).i32Or().i32Store(0);
    // w[1] = (x7 << 3) | (x6 >> 26)
    f.get(dst).get(x[7]).i32Const(3).i32Shl().get(x[6]).i32Const(26).i32ShrU().i32Or().i32Store(4);
    // w[2] = ((x6 & 0x3ffffff) << 6) | (x5 >> 23)
    f.get(dst).get(x[6]).i32Const(0x3ffffff).i32And().i32Const(6).i32Shl()
      .get(x[5]).i32Const(23).i32ShrU().i32Or().i32Store(8);
    // w[3] = ((x5 & 0x7fffff) << 9) | (x4 >> 20)
    f.get(dst).get(x[5]).i32Const(0x7fffff).i32And().i32Const(9).i32Shl()
      .get(x[4]).i32Const(20).i32ShrU().i32Or().i32Store(12);
    // w[4] = ((x4 & 0xfffff) << 12) | (x3 >> 17)
    f.get(dst).get(x[4]).i32Const(0xfffff).i32And().i32Const(12).i32Shl()
      .get(x[3]).i32Const(17).i32ShrU().i32Or().i32Store(16);
    // w[5] = ((x3 & 0x1ffff) << 15) | (x2 >> 14)
    f.get(dst).get(x[3]).i32Const(0x1ffff).i32And().i32Const(15).i32Shl()
      .get(x[2]).i32Const(14).i32ShrU().i32Or().i32Store(20);
    // w[6] = ((x2 & 0x3fff) << 18) | (x1 >> 11)
    f.get(dst).get(x[2]).i32Const(0x3fff).i32And().i32Const(18).i32Shl()
      .get(x[1]).i32Const(11).i32ShrU().i32Or().i32Store(24);
    // w[7] = ((x1 & 0x7ff) << 21) | (x0 >> 8)
    f.get(dst).get(x[1]).i32Const(0x7ff).i32And().i32Const(21).i32Shl()
      .get(x[0]).i32Const(8).i32ShrU().i32Or().i32Store(28);
    // w[8] = ((x0 & 0xff) << 24) | 0x00800000
    f.get(dst).get(x[0]).i32Const(0xff).i32And().i32Const(24).i32Shl()
      .i32Const(0x00800000).i32Or().i32Store(32);
  });
}

function buildCheckHash160x4SimdClean(mb: WasmModuleBuilder): number {
  return mb.defineFunction([], [WasmType.I32], (f) => {
    const rw = f.addLocals(16, WasmType.V128);
    const a = f.addLocal(WasmType.V128);
    const b = f.addLocal(WasmType.V128);
    const c = f.addLocal(WasmType.V128);
    const d = f.addLocal(WasmType.V128);
    const e = f.addLocal(WasmType.V128);
    const ff = f.addLocal(WasmType.V128);
    const g = f.addLocal(WasmType.V128);
    const h = f.addLocal(WasmType.V128);
    const tmp1 = f.addLocal(WasmType.V128);
    const tmp2 = f.addLocal(WasmType.V128);
    const mask00ff = f.addLocal(WasmType.V128);
    const maskff00 = f.addLocal(WasmType.V128);
    const al = f.addLocal(WasmType.V128);
    const bl = f.addLocal(WasmType.V128);
    const cl = f.addLocal(WasmType.V128);
    const dl = f.addLocal(WasmType.V128);
    const el = f.addLocal(WasmType.V128);
    const ar = f.addLocal(WasmType.V128);
    const br = f.addLocal(WasmType.V128);
    const cr = f.addLocal(WasmType.V128);
    const dr = f.addLocal(WasmType.V128);
    const er = f.addLocal(WasmType.V128);
    const matchMask = f.addLocal(WasmType.I32);

    const splat = (val: number) => f.i32Const(val).i32x4Splat();
    const rotrVec = (vec: number, n: number) =>
      f.get(vec).i32Const(n).i32x4ShrU()
        .get(vec).i32Const(32 - n).i32x4Shl()
        .v128Or();
    const rotlVec = (vec: number, n: number) =>
      f.get(vec).i32Const(n).i32x4Shl()
        .get(vec).i32Const(32 - n).i32x4ShrU()
        .v128Or();
    const rotlTmp1 = (n: number) =>
      f.get(tmp1).i32Const(n).i32x4Shl()
        .get(tmp1).i32Const(32 - n).i32x4ShrU()
        .v128Or();

    for (let wi = 0; wi < 9; wi++) {
      f.i32Const(MEM_HASH_WORDS + wi * 4).i32Load(0).i32x4Splat()
        .i32Const(MEM_HASH_WORDS + 36 + wi * 4).i32Load(0).i32x4ReplaceLane(1)
        .i32Const(MEM_HASH_WORDS + 72 + wi * 4).i32Load(0).i32x4ReplaceLane(2)
        .i32Const(MEM_HASH_WORDS + 108 + wi * 4).i32Load(0).i32x4ReplaceLane(3)
        .set(rw[wi]);
    }
    splat(0);
    for (let wi = 9; wi <= 14; wi++) {
      if (wi < 14) f.tee(rw[wi]);
      else f.set(rw[wi]);
    }
    splat(264);
    f.set(rw[15]);

    splat(0x6a09e667 | 0); f.set(a);
    splat(0xbb67ae85 | 0); f.set(b);
    splat(0x3c6ef372 | 0); f.set(c);
    splat(0xa54ff53a | 0); f.set(d);
    splat(0x510e527f | 0); f.set(e);
    splat(0x9b05688c | 0); f.set(ff);
    splat(0x1f83d9ab | 0); f.set(g);
    splat(0x5be0cd19 | 0); f.set(h);

    const vars = [a, b, c, d, e, ff, g, h];
    for (let r = 0; r < 64; r++) {
      const ia = vars[(64 - r) % 8];
      const ib = vars[(65 - r) % 8];
      const ic = vars[(66 - r) % 8];
      const id = vars[(67 - r) % 8];
      const ie = vars[(68 - r) % 8];
      const iff = vars[(69 - r) % 8];
      const ig = vars[(70 - r) % 8];
      const ih = vars[(71 - r) % 8];

      const slot = r & 15;
      if (r >= 16) {
        const w15 = rw[(r - 15) & 15];
        const w2 = rw[(r - 2) & 15];
        const w16 = rw[(r - 16) & 15];
        const w7 = rw[(r - 7) & 15];
        const isW15Zero = r - 15 >= 9 && r - 15 <= 14;
        const isW2Zero = r - 2 >= 9 && r - 2 <= 14;
        const isW7Zero = r - 7 >= 9 && r - 7 <= 14;

        f.get(w16);
        if (!isW15Zero) {
          rotrVec(w15, 7);
          rotrVec(w15, 18);
          f.v128Xor();
          f.get(w15).i32Const(3).i32x4ShrU().v128Xor();
          f.i32x4Add();
        }
        if (!isW7Zero) f.get(w7).i32x4Add();
        if (!isW2Zero) {
          rotrVec(w2, 17);
          rotrVec(w2, 19);
          f.v128Xor();
          f.get(w2).i32Const(10).i32x4ShrU().v128Xor();
          f.i32x4Add();
        }
        f.set(rw[slot]);
      }

      rotrVec(ie, 6);
      rotrVec(ie, 11);
      f.v128Xor();
      rotrVec(ie, 25);
      f.v128Xor();
      f.get(iff).get(ig).get(ie).v128Bitselect();
      f.i32x4Add();
      f.get(ih).i32x4Add();
      splat(SHA256_K[r] | 0);
      f.i32x4Add();
      if (!(r >= 9 && r <= 14)) {
        f.get(rw[slot]).i32x4Add();
      }
      f.set(tmp1);

      rotrVec(ia, 2);
      rotrVec(ia, 13);
      f.v128Xor();
      rotrVec(ia, 22);
      f.v128Xor();
      f.get(ic).get(ia).get(ia).get(ib).v128Xor().v128Bitselect();
      f.i32x4Add();
      f.set(tmp2);

      f.get(id).get(tmp1).i32x4Add().set(id);
      f.get(tmp1).get(tmp2).i32x4Add().set(ih);
    }

    splat(0x00ff00ff); f.set(mask00ff);
    splat(0xff00ff00 | 0); f.set(maskff00);
    const shaIv = [
      0x6a09e667 | 0, 0xbb67ae85 | 0, 0x3c6ef372 | 0, 0xa54ff53a | 0,
      0x510e527f | 0, 0x9b05688c | 0, 0x1f83d9ab | 0, 0x5be0cd19 | 0,
    ];
    for (let i = 0; i < 8; i++) {
      splat(shaIv[i]);
      f.get(vars[i]).i32x4Add().set(tmp1);
      f.get(tmp1).i32Const(8).i32x4Shl()
        .get(tmp1).i32Const(24).i32x4ShrU()
        .v128Or()
        .get(mask00ff).v128And()
        .get(tmp1).i32Const(8).i32x4ShrU()
        .get(tmp1).i32Const(24).i32x4Shl()
        .v128Or()
        .get(maskff00).v128And()
        .v128Or()
        .set(rw[i]);
    }
    splat(0x80); f.set(rw[8]);
    splat(256); f.set(rw[14]);

    splat(0x67452301 | 0); f.tee(al).set(ar);
    splat(0xefcdab89 | 0); f.tee(bl).set(br);
    splat(0x98badcfe | 0); f.tee(cl).set(cr);
    splat(0x10325476 | 0); f.tee(dl).set(dr);
    splat(0xc3d2e1f0 | 0); f.tee(el).set(er);

    const lState = [al, bl, cl, dl, el];
    const rState = [ar, br, cr, dr, er];

    const emitRmdLeftRound = (j: number) => {
      const ia = lState[0], ib = lState[1], ic = lState[2], id = lState[3], ie = lState[4];
      let kl = 0;
      if (j < 16) {
        kl = 0;
        f.get(ib).get(ic).v128Xor().get(id).v128Xor();
      } else if (j < 32) {
        kl = 0x5a827999;
        f.get(ic).get(id).get(ib).v128Bitselect();
      } else if (j < 48) {
        kl = 0x6ed9eba1;
        f.get(ib).get(ic).v128Not().v128Or().get(id).v128Xor();
      } else if (j < 64) {
        kl = 0x8f1bbcdc | 0;
        f.get(ib).get(ic).get(id).v128Bitselect();
      } else {
        kl = 0xa953fd4e | 0;
        f.get(ib).get(ic).get(id).v128Not().v128Or().v128Xor();
      }
      f.get(ia).i32x4Add();
      const mIdx = RMD_R1[j];
      if (!((mIdx >= 9 && mIdx <= 13) || mIdx === 15)) f.get(rw[mIdx]).i32x4Add();
      if (kl !== 0) {
        splat(kl);
        f.i32x4Add();
      }
      f.set(tmp1);
      rotlTmp1(RMD_S1[j]);
      f.get(ie).i32x4Add().set(ia);
      rotlVec(ic, 10);
      f.set(ic);
      lState[0] = ie;
      lState[1] = ia;
      lState[2] = ib;
      lState[3] = ic;
      lState[4] = id;
    };

    const emitRmdRightRound = (j: number) => {
      const ia = rState[0], ib = rState[1], ic = rState[2], id = rState[3], ie = rState[4];
      let kr = 0;
      if (j < 16) {
        kr = 0x50a28be6;
        f.get(ib).get(ic).get(id).v128Not().v128Or().v128Xor();
      } else if (j < 32) {
        kr = 0x5c4dd124;
        f.get(ib).get(ic).get(id).v128Bitselect();
      } else if (j < 48) {
        kr = 0x6d703ef3;
        f.get(ib).get(ic).v128Not().v128Or().get(id).v128Xor();
      } else if (j < 64) {
        kr = 0x7a6d76e9;
        f.get(ic).get(id).get(ib).v128Bitselect();
      } else {
        kr = 0;
        f.get(ib).get(ic).v128Xor().get(id).v128Xor();
      }
      f.get(ia).i32x4Add();
      const mIdx = RMD_R2[j];
      if (!((mIdx >= 9 && mIdx <= 13) || mIdx === 15)) f.get(rw[mIdx]).i32x4Add();
      if (kr !== 0) {
        splat(kr);
        f.i32x4Add();
      }
      f.set(tmp1);
      rotlTmp1(RMD_S2[j]);
      f.get(ie).i32x4Add().set(ia);
      rotlVec(ic, 10);
      f.set(ic);
      rState[0] = ie;
      rState[1] = ia;
      rState[2] = ib;
      rState[3] = ic;
      rState[4] = id;
    };

    for (let j = 0; j < 78; j++) {
      emitRmdLeftRound(j);
      emitRmdRightRound(j);
    }
    emitRmdLeftRound(78);

    // Early check h0 = 0xefcdab89 + bl_78 + rotl(br_77, 10)
    splat(0xefcdab89 | 0);
    f.get(lState[1]).i32x4Add();
    rotlVec(rState[1], 10);
    f.i32x4Add();
    f.i32Const(MEM_TARGET_WORDS).i32Load(0).i32x4Splat();
    f.i32x4Eq().i32x4Bitmask().tee(matchMask);

    f.i32Eqz().if_();
    {
      f.i32Const(0).return_();
    }
    f.end();

    // Rare h0 match (1 in 1 billion batches): finish final 3 half-rounds & verify h1..h4
    emitRmdRightRound(78);
    emitRmdLeftRound(79);
    emitRmdRightRound(79);

    const [alF, blF, clF, dlF, elF] = lState;
    const [arF, brF, crF, drF, erF] = rState;

    const checkWord = (iv: number, lVar: number, rVar: number, wordIdx: number) => {
      splat(iv);
      f.get(lVar).i32x4Add().get(rVar).i32x4Add();
      f.i32Const(MEM_TARGET_WORDS + wordIdx * 4).i32Load(0).i32x4Splat();
      f.i32x4Eq().i32x4Bitmask();
      f.get(matchMask).i32And().set(matchMask);
    };

    checkWord(0x98badcfe | 0, dlF, erF, 1);
    checkWord(0x10325476 | 0, elF, arF, 2);
    checkWord(0xc3d2e1f0 | 0, alF, brF, 3);
    checkWord(0x67452301 | 0, blF, crF, 4);
    f.get(matchMask);
  }, 'check_hash160_4x');
}

/**
 * Scalar i32 fallback of check_hash160_4x for environments without WASM v128 SIMD.
 */
function buildCheckHash160x4Scalar(mb: WasmModuleBuilder): number {
  return mb.defineFunction([], [WasmType.I32], (f) => {
    const lane = f.addLocal(WasmType.I32);
    const base = f.addLocal(WasmType.I32);
    const w = f.addLocals(16, WasmType.I32);
    const a = f.addLocal(WasmType.I32);
    const b = f.addLocal(WasmType.I32);
    const c = f.addLocal(WasmType.I32);
    const d = f.addLocal(WasmType.I32);
    const e = f.addLocal(WasmType.I32);
    const ff = f.addLocal(WasmType.I32);
    const g = f.addLocal(WasmType.I32);
    const h = f.addLocal(WasmType.I32);
    const tmp1 = f.addLocal(WasmType.I32);
    const tmp2 = f.addLocal(WasmType.I32);
    const al = f.addLocal(WasmType.I32);
    const bl = f.addLocal(WasmType.I32);
    const cl = f.addLocal(WasmType.I32);
    const dl = f.addLocal(WasmType.I32);
    const el = f.addLocal(WasmType.I32);
    const ar = f.addLocal(WasmType.I32);
    const br = f.addLocal(WasmType.I32);
    const cr = f.addLocal(WasmType.I32);
    const dr = f.addLocal(WasmType.I32);
    const er = f.addLocal(WasmType.I32);

    const rotr = (v: number, n: number) => f.get(v).i32Const(n).i32Rotr();
    const rotl = (v: number, n: number) => f.get(v).i32Const(n).i32Rotl();

    f.i32Const(0).set(lane);
    f.block();
    f.loop();
    {
      f.get(lane).i32Const(4).i32GeU().brIf(1);
      f.i32Const(MEM_HASH_WORDS).get(lane).i32Const(36).i32Mul().i32Add().set(base);
      for (let i = 0; i < 9; i++) {
        f.get(base).i32Load(i * 4).set(w[i]);
      }
      for (let i = 9; i < 15; i++) f.i32Const(0).set(w[i]);
      f.i32Const(264).set(w[15]);

      f.i32Const(0x6a09e667 | 0).set(a);
      f.i32Const(0xbb67ae85 | 0).set(b);
      f.i32Const(0x3c6ef372 | 0).set(c);
      f.i32Const(0xa54ff53a | 0).set(d);
      f.i32Const(0x510e527f | 0).set(e);
      f.i32Const(0x9b05688c | 0).set(ff);
      f.i32Const(0x1f83d9ab | 0).set(g);
      f.i32Const(0x5be0cd19 | 0).set(h);

      const vars = [a, b, c, d, e, ff, g, h];
      for (let r = 0; r < 64; r++) {
        const ia = vars[(64 - r) % 8];
        const ib = vars[(65 - r) % 8];
        const ic = vars[(66 - r) % 8];
        const id = vars[(67 - r) % 8];
        const ie = vars[(68 - r) % 8];
        const iff = vars[(69 - r) % 8];
        const ig = vars[(70 - r) % 8];
        const ih = vars[(71 - r) % 8];
        const slot = r & 15;
        if (r >= 16) {
          const w15 = w[(r - 15) & 15];
          const w2 = w[(r - 2) & 15];
          const w16 = w[(r - 16) & 15];
          const w7 = w[(r - 7) & 15];
          f.get(w16);
          rotr(w15, 7); rotr(w15, 18); f.i32Xor(); f.get(w15).i32Const(3).i32ShrU().i32Xor(); f.i32Add();
          f.get(w7).i32Add();
          rotr(w2, 17); rotr(w2, 19); f.i32Xor(); f.get(w2).i32Const(10).i32ShrU().i32Xor(); f.i32Add();
          f.set(w[slot]);
        }
        rotr(ie, 6); rotr(ie, 11); f.i32Xor(); rotr(ie, 25); f.i32Xor();
        f.get(ie).get(iff).i32And().get(ie).i32Const(-1).i32Xor().get(ig).i32And().i32Xor();
        f.i32Add().get(ih).i32Add().i32Const(SHA256_K[r] | 0).i32Add().get(w[slot]).i32Add().set(tmp1);

        rotr(ia, 2); rotr(ia, 13); f.i32Xor(); rotr(ia, 22); f.i32Xor();
        f.get(ia).get(ib).i32And().get(ia).get(ic).i32And().i32Xor().get(ib).get(ic).i32And().i32Xor();
        f.i32Add().set(tmp2);

        f.get(id).get(tmp1).i32Add().set(id);
        f.get(tmp1).get(tmp2).i32Add().set(ih);
      }

      const shaIv = [
        0x6a09e667 | 0, 0xbb67ae85 | 0, 0x3c6ef372 | 0, 0xa54ff53a | 0,
        0x510e527f | 0, 0x9b05688c | 0, 0x1f83d9ab | 0, 0x5be0cd19 | 0,
      ];
      for (let i = 0; i < 8; i++) {
        f.i32Const(shaIv[i]).get(vars[i]).i32Add().set(tmp1);
        f.get(tmp1).i32Const(0xff).i32And().i32Const(24).i32Shl()
          .get(tmp1).i32Const(0xff00).i32And().i32Const(8).i32Shl().i32Or()
          .get(tmp1).i32Const(8).i32ShrU().i32Const(0xff00).i32And().i32Or()
          .get(tmp1).i32Const(24).i32ShrU().i32Const(0xff).i32And().i32Or()
          .set(w[i]);
      }
      f.i32Const(0x80).set(w[8]);
      for (let i = 9; i < 14; i++) f.i32Const(0).set(w[i]);
      f.i32Const(256).set(w[14]);
      f.i32Const(0).set(w[15]);

      f.i32Const(0x67452301 | 0).tee(al).set(ar);
      f.i32Const(0xefcdab89 | 0).tee(bl).set(br);
      f.i32Const(0x98badcfe | 0).tee(cl).set(cr);
      f.i32Const(0x10325476 | 0).tee(dl).set(dr);
      f.i32Const(0xc3d2e1f0 | 0).tee(el).set(er);

      const ls = [al, bl, cl, dl, el];
      const rs = [ar, br, cr, dr, er];

      for (let j = 0; j < 80; j++) {
        {
          const [ia, ib, ic, id, ie] = ls;
          let kl = 0;
          if (j < 16) { kl = 0; f.get(ib).get(ic).i32Xor().get(id).i32Xor(); }
          else if (j < 32) { kl = 0x5a827999; f.get(ib).get(ic).i32And().get(ib).i32Const(-1).i32Xor().get(id).i32And().i32Or(); }
          else if (j < 48) { kl = 0x6ed9eba1; f.get(ib).get(ic).i32Const(-1).i32Xor().i32Or().get(id).i32Xor(); }
          else if (j < 64) { kl = 0x8f1bbcdc | 0; f.get(ib).get(id).i32And().get(ic).get(id).i32Const(-1).i32Xor().i32And().i32Or(); }
          else { kl = 0xa953fd4e | 0; f.get(ib).get(ic).get(id).i32Const(-1).i32Xor().i32Or().i32Xor(); }
          f.get(ia).i32Add().get(w[RMD_R1[j]]).i32Add().i32Const(kl).i32Add()
            .i32Const(RMD_S1[j]).i32Rotl().get(ie).i32Add().set(ia);
          rotl(ic, 10); f.set(ic);
          ls[0] = ie; ls[1] = ia; ls[2] = ib; ls[3] = ic; ls[4] = id;
        }
        {
          const [ia, ib, ic, id, ie] = rs;
          let kr = 0;
          if (j < 16) { kr = 0x50a28be6; f.get(ib).get(ic).get(id).i32Const(-1).i32Xor().i32Or().i32Xor(); }
          else if (j < 32) { kr = 0x5c4dd124; f.get(ib).get(id).i32And().get(ic).get(id).i32Const(-1).i32Xor().i32And().i32Or(); }
          else if (j < 48) { kr = 0x6d703ef3; f.get(ib).get(ic).i32Const(-1).i32Xor().i32Or().get(id).i32Xor(); }
          else if (j < 64) { kr = 0x7a6d76e9; f.get(ib).get(ic).i32And().get(ib).i32Const(-1).i32Xor().get(id).i32And().i32Or(); }
          else { kr = 0; f.get(ib).get(ic).i32Xor().get(id).i32Xor(); }
          f.get(ia).i32Add().get(w[RMD_R2[j]]).i32Add().i32Const(kr).i32Add()
            .i32Const(RMD_S2[j]).i32Rotl().get(ie).i32Add().set(ia);
          rotl(ic, 10); f.set(ic);
          rs[0] = ie; rs[1] = ia; rs[2] = ib; rs[3] = ic; rs[4] = id;
        }
      }

      // Check all 5 words
      f.i32Const(0xefcdab89 | 0).get(ls[2]).i32Add().get(rs[3]).i32Add()
        .i32Const(MEM_TARGET_WORDS).i32Load(0).i32Eq();
      f.if_();
      {
        f.i32Const(0x98badcfe | 0).get(ls[3]).i32Add().get(rs[4]).i32Add()
          .i32Const(MEM_TARGET_WORDS).i32Load(4).i32Eq()
          .i32Const(0x10325476 | 0).get(ls[4]).i32Add().get(rs[0]).i32Add()
          .i32Const(MEM_TARGET_WORDS).i32Load(8).i32Eq()
          .i32And()
          .i32Const(0xc3d2e1f0 | 0).get(ls[0]).i32Add().get(rs[1]).i32Add()
          .i32Const(MEM_TARGET_WORDS).i32Load(12).i32Eq()
          .i32And()
          .i32Const(0x67452301 | 0).get(ls[1]).i32Add().get(rs[2]).i32Add()
          .i32Const(MEM_TARGET_WORDS).i32Load(16).i32Eq()
          .i32And();
        f.if_();
        {
          f.i32Const(1).get(lane).i32Shl().return_();
        }
        f.end();
      }
      f.end();

      f.get(lane).i32Const(1).i32Add().set(lane);
      f.br(0);
    }
    f.end();
    f.end();
    f.i32Const(0);
  }, 'check_hash160_4x');
}

// Symmetric (±i*G) Montgomery batch scanner
function buildScanSymmetricBatchClean(
  mb: WasmModuleBuilder,
  fnSub: number,
  fnMul: number,
  fnSqr: number,
  fnInv: number,
  fnIsZero: number,
  fnEq: number,
  fnCopy: number,
  fnDblAff: number,
  fnPackLane: number,
  fnCheck4x: number
): number {
  const S_BASE = 0x5B000;
  const T_INV = S_BASE + 0 * FE_BYTES;
  const T_INVDX = S_BASE + 1 * FE_BYTES;
  const T_DY = S_BASE + 2 * FE_BYTES;
  const T_LAM = S_BASE + 3 * FE_BYTES;
  const T_X3 = S_BASE + 4 * FE_BYTES;
  const T_Y3 = S_BASE + 5 * FE_BYTES;
  const T_RUN = S_BASE + 6 * FE_BYTES;
  const T_DIFF = S_BASE + 7 * FE_BYTES;
  const T_NEXT_CX = S_BASE + 8 * FE_BYTES;
  const T_NEXT_CY = S_BASE + 9 * FE_BYTES;

  return mb.defineFunction(
    [WasmType.I32, WasmType.I32, WasmType.I32],
    [WasmType.I32],
    (f) => {
      const [halfMinus, halfPlus, advanceCenter] = [0, 1, 2];
      const maxH = f.addLocal(WasmType.I32);
      const totalSlots = f.addLocal(WasmType.I32);
      const i = f.addLocal(WasmType.I32);
      const dxPtr = f.addLocal(WasmType.I32);
      const prefPtr = f.addLocal(WasmType.I32);
      const prevPrefPtr = f.addLocal(WasmType.I32);
      const oxPtr = f.addLocal(WasmType.I32);
      const oyPtr = f.addLocal(WasmType.I32);
      const noyPtr = f.addLocal(WasmType.I32);
      const laneCount = f.addLocal(WasmType.I32);
      const laneOffsets = f.addLocals(4, WasmType.I32);
      const hitMask = f.addLocal(WasmType.I32);
      const hasEdge = f.addLocal(WasmType.I32);
      const dstLane = f.addLocal(WasmType.I32);

      const queuePointAndCheck = (xPtrAddr: number, pushKeyOffset: () => void, yPtrAddr: number) => {
        f.get(laneCount).i32Const(xPtrAddr).i32Const(yPtrAddr).call(fnPackLane);
        for (let k = 0; k < 4; k++) {
          f.get(laneCount).i32Const(k).i32Eq().if_();
          pushKeyOffset();
          f.set(laneOffsets[k]);
          f.end();
        }
        f.get(laneCount).i32Const(1).i32Add().tee(laneCount);
        f.i32Const(4).i32Eq().if_();
        {
          f.call(fnCheck4x).tee(hitMask);
          f.i32Const(0).i32Ne().if_();
          {
            for (let k = 0; k < 4; k++) {
              f.get(hitMask).i32Const(1 << k).i32And().if_();
              f.get(laneOffsets[k]).return_();
              f.end();
            }
          }
          f.end();
          f.i32Const(0).set(laneCount);
        }
        f.end();
      };

      f.i32Const(0).set(laneCount);
      f.i32Const(0).set(hasEdge);

      f.get(halfMinus).get(halfPlus).get(halfMinus).get(halfPlus).i32GtS().select().set(maxH);
      queuePointAndCheck(MEM_CENTER_X, () => f.get(halfMinus), MEM_CENTER_Y);

      f.get(maxH).i32Const(1).i32Add().get(maxH).get(advanceCenter).select().set(totalSlots);

      f.get(totalSlots).i32Const(0).i32GtS().if_();
      {
        f.i32Const(T_RUN).i64Const(1n).i64Store(0);
        for (let l = 1; l < 9; l++) f.i32Const(T_RUN).i64Const(0n).i64Store(l * 8);

        f.i32Const(1).set(i);
        f.block();
        f.loop();
        {
          f.get(i).get(totalSlots).i32GtS().brIf(1);

          f.get(advanceCenter).i32Const(0).i32Ne()
            .get(i).get(totalSlots).i32Eq().i32And();
          f.if_();
          {
            f.i32Const(MEM_STRIDE_X).set(oxPtr);
          }
          f.else_();
          {
            f.i32Const(MEM_OFF_X_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(oxPtr);
          }
          f.end();

          f.i32Const(MEM_DX_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(dxPtr);
          f.i32Const(MEM_PREF_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(prefPtr);

          f.i32Const(T_DIFF).get(oxPtr).i32Const(MEM_CENTER_X).call(fnSub);
          f.i32Const(T_DIFF).call(fnIsZero).if_();
          {
            f.i32Const(MEM_ZMASK_BASE).get(i).i32Add().i32Const(1).i32Store8(0);
            f.i32Const(1).set(hasEdge);
            f.get(dxPtr).i64Const(1n).i64Store(0);
            for (let l = 1; l < 9; l++) f.get(dxPtr).i64Const(0n).i64Store(l * 8);
          }
          f.else_();
          {
            f.i32Const(MEM_ZMASK_BASE).get(i).i32Add().i32Const(0).i32Store8(0);
            f.get(dxPtr).i32Const(T_DIFF).call(fnCopy);
          }
          f.end();

          f.i32Const(T_RUN).i32Const(T_RUN).get(dxPtr).call(fnMul);
          f.get(prefPtr).i32Const(T_RUN).call(fnCopy);

          f.get(i).i32Const(1).i32Add().set(i);
          f.br(0);
        }
        f.end();
        f.end();

        f.i32Const(T_INV).i32Const(MEM_PREF_BASE).get(totalSlots).i32Const(FE_BYTES).i32Mul().i32Add().call(fnInv);

        f.get(totalSlots).set(i);
        f.block();
        f.loop();
        {
          f.get(i).i32Const(1).i32LtS().brIf(1);

          f.i32Const(MEM_DX_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(dxPtr);
          f.get(i).i32Const(1).i32GtS().if_();
          {
            f.i32Const(MEM_PREF_BASE).get(i).i32Const(1).i32Sub().i32Const(FE_BYTES).i32Mul().i32Add().set(prevPrefPtr);
            f.i32Const(T_INVDX).i32Const(T_INV).get(prevPrefPtr).call(fnMul);
          }
          f.else_();
          {
            f.i32Const(T_INVDX).i32Const(T_INV).call(fnCopy);
          }
          f.end();
          f.i32Const(T_INV).i32Const(T_INV).get(dxPtr).call(fnMul);

          f.get(advanceCenter).i32Const(0).i32Ne()
            .get(i).get(totalSlots).i32Eq().i32And();
          f.if_();
          {
            f.get(hasEdge).i32Const(0).i32Ne()
              .i32Const(MEM_ZMASK_BASE).get(i).i32Add().i32Load8U(0).i32And();
            f.if_();
            {
              f.i32Const(MEM_CENTER_Y).i32Const(MEM_STRIDE_Y).call(fnEq);
              f.if_();
              {
                f.i32Const(T_NEXT_CX).i32Const(T_NEXT_CY).i32Const(MEM_CENTER_X).i32Const(MEM_CENTER_Y).call(fnDblAff);
              }
              f.else_();
              {
                for (let l = 0; l < 9; l++) {
                  f.i32Const(T_NEXT_CX).i64Const(0n).i64Store(l * 8);
                  f.i32Const(T_NEXT_CY).i64Const(0n).i64Store(l * 8);
                }
              }
              f.end();
            }
            f.else_();
            {
              f.i32Const(T_DY).i32Const(MEM_STRIDE_Y).i32Const(MEM_CENTER_Y).call(fnSub);
              f.i32Const(T_LAM).i32Const(T_DY).i32Const(T_INVDX).call(fnMul);
              f.i32Const(T_X3).i32Const(T_LAM).call(fnSqr);
              f.i32Const(T_X3).i32Const(T_X3).i32Const(MEM_CENTER_X).call(fnSub);
              f.i32Const(T_NEXT_CX).i32Const(T_X3).i32Const(MEM_STRIDE_X).call(fnSub);
              f.i32Const(T_DY).i32Const(MEM_CENTER_X).i32Const(T_NEXT_CX).call(fnSub);
              f.i32Const(T_DY).i32Const(T_LAM).i32Const(T_DY).call(fnMul);
              f.i32Const(T_NEXT_CY).i32Const(T_DY).i32Const(MEM_CENTER_Y).call(fnSub);
            }
            f.end();
          }
          f.else_();
          {
            f.i32Const(MEM_OFF_X_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(oxPtr);
            f.i32Const(MEM_OFF_Y_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(oyPtr);
            f.i32Const(MEM_NEG_Y_BASE).get(i).i32Const(FE_BYTES).i32Mul().i32Add().set(noyPtr);

            f.get(i).get(halfPlus).i32LeS().if_();
            {
              f.get(hasEdge).i32Const(0).i32Ne()
                .i32Const(MEM_ZMASK_BASE).get(i).i32Add().i32Load8U(0).i32And();
              f.if_();
              {
                f.i32Const(MEM_CENTER_Y).get(oyPtr).call(fnEq);
                f.if_();
                {
                  f.i32Const(T_X3).i32Const(T_Y3).i32Const(MEM_CENTER_X).i32Const(MEM_CENTER_Y).call(fnDblAff);
                  queuePointAndCheck(T_X3, () => f.get(halfMinus).get(i).i32Add(), T_Y3);
                }
                f.end();
              }
              f.else_();
              {
                f.i32Const(T_DY).get(oyPtr).i32Const(MEM_CENTER_Y).call(fnSub);
                f.i32Const(T_LAM).i32Const(T_DY).i32Const(T_INVDX).call(fnMul);
                f.i32Const(T_X3).i32Const(T_LAM).call(fnSqr);
                f.i32Const(T_X3).i32Const(T_X3).i32Const(MEM_CENTER_X).call(fnSub);
                f.i32Const(T_X3).i32Const(T_X3).get(oxPtr).call(fnSub);
                f.i32Const(T_DY).i32Const(MEM_CENTER_X).i32Const(T_X3).call(fnSub);
                f.i32Const(T_DY).i32Const(T_LAM).i32Const(T_DY).call(fnMul);
                f.i32Const(T_Y3).i32Const(T_DY).i32Const(MEM_CENTER_Y).call(fnSub);
                queuePointAndCheck(T_X3, () => f.get(halfMinus).get(i).i32Add(), T_Y3);
              }
              f.end();
            }
            f.end();

            f.get(i).get(halfMinus).i32LeS().if_();
            {
              f.get(hasEdge).i32Const(0).i32Ne()
                .i32Const(MEM_ZMASK_BASE).get(i).i32Add().i32Load8U(0).i32And();
              f.if_();
              {
                f.i32Const(MEM_CENTER_Y).get(noyPtr).call(fnEq);
                f.if_();
                {
                  f.i32Const(T_X3).i32Const(T_Y3).i32Const(MEM_CENTER_X).i32Const(MEM_CENTER_Y).call(fnDblAff);
                  queuePointAndCheck(T_X3, () => f.get(halfMinus).get(i).i32Sub(), T_Y3);
                }
                f.end();
              }
              f.else_();
              {
                f.i32Const(T_DY).get(noyPtr).i32Const(MEM_CENTER_Y).call(fnSub);
                f.i32Const(T_LAM).i32Const(T_DY).i32Const(T_INVDX).call(fnMul);
                f.i32Const(T_X3).i32Const(T_LAM).call(fnSqr);
                f.i32Const(T_X3).i32Const(T_X3).i32Const(MEM_CENTER_X).call(fnSub);
                f.i32Const(T_X3).i32Const(T_X3).get(oxPtr).call(fnSub);
                f.i32Const(T_DY).i32Const(MEM_CENTER_X).i32Const(T_X3).call(fnSub);
                f.i32Const(T_DY).i32Const(T_LAM).i32Const(T_DY).call(fnMul);
                f.i32Const(T_Y3).i32Const(T_DY).i32Const(MEM_CENTER_Y).call(fnSub);
                queuePointAndCheck(T_X3, () => f.get(halfMinus).get(i).i32Sub(), T_Y3);
              }
              f.end();
            }
            f.end();
          }
          f.end();

          f.get(i).i32Const(1).i32Sub().set(i);
          f.br(0);
        }
        f.end();
        f.end();

        // Update CENTER_X / CENTER_Y if advanceCenter != 0
        f.get(advanceCenter).i32Const(0).i32Ne().if_();
        {
          f.i32Const(MEM_CENTER_X).i32Const(T_NEXT_CX).call(fnCopy);
          f.i32Const(MEM_CENTER_Y).i32Const(T_NEXT_CY).call(fnCopy);
        }
        f.end();
      }
      f.end();

      // Flush remaining 1..3 points in laneCount
      f.get(laneCount).i32Const(0).i32GtS().if_();
      {
        f.get(laneCount).set(i);
        f.block();
        f.loop();
        {
          f.get(i).i32Const(4).i32GeS().brIf(1);
          f.i32Const(MEM_HASH_WORDS).get(i).i32Const(36).i32Mul().i32Add().set(dstLane);
          for (let wIdx = 0; wIdx < 9; wIdx++) {
            f.get(dstLane).i32Const(MEM_HASH_WORDS).i32Load(wIdx * 4).i32Store(wIdx * 4);
          }
          f.get(i).i32Const(1).i32Add().set(i);
          f.br(0);
        }
        f.end();
        f.end();

        f.call(fnCheck4x).tee(hitMask);
        f.i32Const(0).i32Ne().if_();
        {
          for (let k = 0; k < 4; k++) {
            f.get(k).get(laneCount).i32LtS()
              .get(hitMask).i32Const(1 << k).i32And().i32Const(0).i32Ne()
              .i32And();
            f.if_();
            {
              f.get(laneOffsets[k]).return_();
            }
            f.end();
          }
        }
        f.end();
      }
      f.end();

      f.i32Const(-1);
    },
    'scan_symmetric_batch'
  );
}

function buildScanNBatches(
  mb: WasmModuleBuilder,
  fnScanSym: number
): number {
  return mb.defineFunction(
    [WasmType.I32, WasmType.I32],
    [WasmType.I32],
    (f) => {
      const half = 0;
      const numBatches = 1;
      const b = f.addLocal(WasmType.I32);
      const hit = f.addLocal(WasmType.I32);
      const stride = f.addLocal(WasmType.I32);

      f.get(half).i32Const(1).i32Shl().i32Const(1).i32Add().set(stride);
      f.i32Const(0).set(b);
      f.block();
      f.loop();
      {
        f.get(b).get(numBatches).i32GeS().brIf(1);
        f.get(half).get(half).i32Const(1).call(fnScanSym).tee(hit);
        f.i32Const(0).i32GeS().if_();
        {
          f.get(b).get(stride).i32Mul().get(hit).i32Add().return_();
        }
        f.end();
        f.get(b).i32Const(1).i32Add().set(b);
        f.br(0);
      }
      f.end();
      f.end();
      f.i32Const(-1);
    },
    'scan_n_batches'
  );
}

// Keep unused reference silenced cleanly
void MEM_TMP_A;
void MEM_TMP_B;
void MEM_TMP_C;
void MEM_HASH_V128;
void MEM_SCRATCH_PT;

let cachedSimdBytes: Uint8Array | null = null;
let cachedScalarBytes: Uint8Array | null = null;
let cachedSimdSupported: boolean | null = null;

function compileWasmBytes(useSimd: boolean): Uint8Array {
  const mb = new WasmModuleBuilder();
  mb.setMemoryPages(9); // 576 KB

  const fnAdd = buildFeAdd(mb);
  const fnSub = buildFeSub(mb);
  const fnMul = buildFeMul(mb);
  const fnSqr = buildFeSqr(mb);
  const fnNorm = buildFeNormalizeP(mb);
  const fnIsZero = buildFeIsZero(mb, fnNorm);
  const fnInv = buildFeInv(mb, fnMul, fnSqr);
  const fnCopy = buildFeCopy(mb);
  const fnEq = buildFeEq(mb, fnNorm);
  buildEcMulG(mb, fnAdd, fnSub, fnMul, fnSqr, fnInv, fnIsZero, fnEq, fnCopy);
  const fnDblAff = buildEcDoubleAffine(mb, fnAdd, fnSub, fnMul, fnSqr, fnInv);
  const fnPackLane = buildPackPointToLane(mb, fnNorm);
  const fnCheck4x = useSimd ? buildCheckHash160x4SimdClean(mb) : buildCheckHash160x4Scalar(mb);
  const fnScanSym = buildScanSymmetricBatchClean(
    mb,
    fnSub,
    fnMul,
    fnSqr,
    fnInv,
    fnIsZero,
    fnEq,
    fnCopy,
    fnDblAff,
    fnPackLane,
    fnCheck4x
  );
  buildScanNBatches(mb, fnScanSym);

  return mb.build();
}

export function isWasmSimdSupported(): boolean {
  if (cachedSimdSupported !== null) return cachedSimdSupported;
  try {
    if (!cachedSimdBytes) cachedSimdBytes = compileWasmBytes(true);
    cachedSimdSupported =
      typeof WebAssembly !== 'undefined' &&
      typeof WebAssembly.validate === 'function' &&
      WebAssembly.validate(cachedSimdBytes as BufferSource);
  } catch {
    cachedSimdSupported = false;
  }
  return cachedSimdSupported;
}

export function getWasmKernelBytes(): { bytes: Uint8Array; simd: boolean } {
  if (isWasmSimdSupported()) {
    if (!cachedSimdBytes) cachedSimdBytes = compileWasmBytes(true);
    return { bytes: cachedSimdBytes, simd: true };
  }
  if (!cachedScalarBytes) cachedScalarBytes = compileWasmBytes(false);
  return { bytes: cachedScalarBytes, simd: false };
}

// Precomputed host tables (computed once per worker/module)
interface HostPrecompTables {
  offX: bigint[];
  offY: bigint[];
  negY: bigint[];
  strideX: bigint;
  strideY: bigint;
  gWinX: bigint[];
  gWinY: bigint[];
}

let cachedPrecomp: HostPrecompTables | null = null;

function getHostPrecompTables(): HostPrecompTables {
  if (cachedPrecomp) return cachedPrecomp;

  const offX = new Array<bigint>(WASM_SYMMETRIC_HALF + 1);
  const offY = new Array<bigint>(WASM_SYMMETRIC_HALF + 1);
  const negY = new Array<bigint>(WASM_SYMMETRIC_HALF + 1);

  let pt = GENERATOR;
  for (let i = 1; i <= WASM_SYMMETRIC_HALF; i++) {
    const aff = pt.toAffine();
    offX[i] = aff.x;
    offY[i] = aff.y;
    negY[i] = SECP256K1_P - aff.y;
    pt = pt.add(GENERATOR);
  }

  // Stride = (2 * 512 + 1) * G = 1025 * G
  const stridePt = GENERATOR.multiply(BigInt(WASM_BATCH_KEYS)).toAffine();

  // 4-bit G window table: 64 windows x 16 entries (0..15)
  const gWinX = new Array<bigint>(64 * 16).fill(0n);
  const gWinY = new Array<bigint>(64 * 16).fill(0n);
  let base = GENERATOR;
  for (let w = 0; w < 64; w++) {
    let cur = base;
    for (let d = 1; d < 16; d++) {
      const aff = cur.toAffine();
      gWinX[w * 16 + d] = aff.x;
      gWinY[w * 16 + d] = aff.y;
      if (d < 15) cur = cur.add(base);
    }
    if (w + 1 < 64) {
      base = base.double().double().double().double();
    }
  }

  cachedPrecomp = {
    offX,
    offY,
    negY,
    strideX: stridePt.x,
    strideY: stridePt.y,
    gWinX,
    gWinY,
  };
  return cachedPrecomp;
}

export interface WasmSecpInstance {
  simdEnabled: boolean;
  memU64: BigUint64Array;
  memU32: Uint32Array;
  setTargetWords: (t0: number, t1: number, t2: number, t3: number, t4: number) => void;
  setCenterScalar: (scalar: bigint) => void;
  scanWindow: (
    startKey: bigint,
    endKey: bigint,
    shouldStop?: () => boolean,
    onBatch?: (delta: number, currentKey: bigint) => void
  ) => bigint | null;
  scanWindowAsync: (
    startKey: bigint,
    endKey: bigint,
    shouldStop: () => boolean,
    burstBatches: number,
    onBurst: (delta: number, currentKey: bigint) => Promise<void> | void
  ) => Promise<bigint | null>;
  scanSymmetricBatchRaw: (halfMinus: number, halfPlus: number, advanceCenter: number) => number;
  exports: {
    fe_add: (out: number, a: number, b: number) => void;
    fe_sub: (out: number, a: number, b: number) => void;
    fe_mul: (out: number, a: number, b: number) => void;
    fe_sqr: (out: number, a: number) => void;
    fe_inv: (out: number, x: number) => void;
    fe_normalize_p: (ptr: number) => void;
    ec_mul_g: (outX: number, outY: number) => void;
    scan_symmetric_batch: (halfMinus: number, halfPlus: number, advanceCenter: number) => number;
    scan_n_batches: (half: number, numBatches: number) => number;
  };
}

export function createWasmSecpInstance(): WasmSecpInstance {
  const { bytes, simd } = getWasmKernelBytes();
  const module = new WebAssembly.Module(bytes as BufferSource);
  const instance = new WebAssembly.Instance(module);
  const exp = instance.exports as unknown as {
    mem: WebAssembly.Memory;
    fe_add: (out: number, a: number, b: number) => void;
    fe_sub: (out: number, a: number, b: number) => void;
    fe_mul: (out: number, a: number, b: number) => void;
    fe_sqr: (out: number, a: number) => void;
    fe_inv: (out: number, x: number) => void;
    fe_normalize_p: (ptr: number) => void;
    ec_mul_g: (outX: number, outY: number) => void;
    scan_symmetric_batch: (halfMinus: number, halfPlus: number, advanceCenter: number) => number;
    scan_n_batches: (half: number, numBatches: number) => number;
  };

  const memU64 = new BigUint64Array(exp.mem.buffer);
  const memU32 = new Uint32Array(exp.mem.buffer);

  // Populate precomputed tables once into this instance's linear memory
  const pre = getHostPrecompTables();
  for (let i = 1; i <= WASM_SYMMETRIC_HALF; i++) {
    writeFeToMem(memU64, MEM_OFF_X_BASE + i * FE_BYTES, pre.offX[i]);
    writeFeToMem(memU64, MEM_OFF_Y_BASE + i * FE_BYTES, pre.offY[i]);
    writeFeToMem(memU64, MEM_NEG_Y_BASE + i * FE_BYTES, pre.negY[i]);
  }
  writeFeToMem(memU64, MEM_STRIDE_X, pre.strideX);
  writeFeToMem(memU64, MEM_STRIDE_Y, pre.strideY);

  for (let idx = 0; idx < 64 * 16; idx++) {
    if (pre.gWinX[idx] !== 0n) {
      writeFeToMem(memU64, MEM_GWIN_BASE + idx * 144, pre.gWinX[idx]);
      writeFeToMem(memU64, MEM_GWIN_BASE + idx * 144 + FE_BYTES, pre.gWinY[idx]);
    }
  }

  const setTargetWords = (t0: number, t1: number, t2: number, t3: number, t4: number) => {
    memU32[0] = t0 >>> 0;
    memU32[1] = t1 >>> 0;
    memU32[2] = t2 >>> 0;
    memU32[3] = t3 >>> 0;
    memU32[4] = t4 >>> 0;
  };

  const setCenterScalar = (scalar: bigint) => {
    const idx = MEM_SCALAR_U64 >> 3;
    const mask64 = 0xffffffffffffffffn;
    memU64[idx] = scalar & mask64;
    memU64[idx + 1] = (scalar >> 64n) & mask64;
    memU64[idx + 2] = (scalar >> 128n) & mask64;
    memU64[idx + 3] = (scalar >> 192n) & mask64;
    exp.ec_mul_g(MEM_CENTER_X, MEM_CENTER_Y);
  };

  const scanWindow = (
    startKey: bigint,
    endKey: bigint,
    shouldStop?: () => boolean,
    onBatch?: (delta: number, currentKey: bigint) => void
  ): bigint | null => {
    if (endKey < startKey) return null;
    const total = endKey - startKey + 1n;
    const fullSize = BigInt(WASM_BATCH_KEYS);
    let cursor = startKey;

    if (total >= fullSize) {
      setCenterScalar(cursor + BigInt(WASM_SYMMETRIC_HALF));
      const totalFull = total / fullSize;
      let remFull = totalFull;
      const chunkMax = 64n;
      while (remFull > 0n) {
        if (shouldStop && shouldStop()) return null;
        const take = remFull > chunkMax ? Number(chunkMax) : Number(remFull);
        const hitOffset = exp.scan_n_batches(WASM_SYMMETRIC_HALF, take);
        if (hitOffset >= 0) {
          const matched = cursor + BigInt(hitOffset);
          if (onBatch) onBatch(hitOffset + 1, matched);
          return matched;
        }
        const checked = take * WASM_BATCH_KEYS;
        const batchEnd = cursor + BigInt(checked - 1);
        cursor += BigInt(checked);
        remFull -= BigInt(take);
        if (onBatch) onBatch(checked, batchEnd);
      }
    }

    if (cursor <= endKey && (!shouldStop || !shouldStop())) {
      const rem = Number(endKey - cursor + 1n);
      const halfMinus = Math.floor((rem - 1) / 2);
      const halfPlus = rem - 1 - halfMinus;
      setCenterScalar(cursor + BigInt(halfMinus));
      const hitOffset = exp.scan_symmetric_batch(halfMinus, halfPlus, 0);
      if (hitOffset >= 0) {
        const matched = cursor + BigInt(hitOffset);
        if (onBatch) onBatch(hitOffset + 1, matched);
        return matched;
      }
      if (onBatch) onBatch(rem, endKey);
    }

    return null;
  };

  const scanWindowAsync = async (
    startKey: bigint,
    endKey: bigint,
    shouldStop: () => boolean,
    burstBatches: number,
    onBurst: (delta: number, currentKey: bigint) => Promise<void> | void
  ): Promise<bigint | null> => {
    if (endKey < startKey) return null;
    const total = endKey - startKey + 1n;
    const fullSize = BigInt(WASM_BATCH_KEYS);
    const chunkMax = BigInt(Math.max(1, burstBatches));
    let cursor = startKey;

    if (total >= fullSize) {
      setCenterScalar(cursor + BigInt(WASM_SYMMETRIC_HALF));
      let remFull = total / fullSize;
      while (remFull > 0n) {
        if (shouldStop()) return null;
        const take = remFull > chunkMax ? Number(chunkMax) : Number(remFull);
        const hitOffset = exp.scan_n_batches(WASM_SYMMETRIC_HALF, take);
        if (hitOffset >= 0) {
          const matched = cursor + BigInt(hitOffset);
          await onBurst(hitOffset + 1, matched);
          return matched;
        }
        const checked = take * WASM_BATCH_KEYS;
        const batchEnd = cursor + BigInt(checked - 1);
        cursor += BigInt(checked);
        remFull -= BigInt(take);
        await onBurst(checked, batchEnd);
      }
    }

    if (cursor <= endKey && !shouldStop()) {
      const rem = Number(endKey - cursor + 1n);
      const halfMinus = Math.floor((rem - 1) / 2);
      const halfPlus = rem - 1 - halfMinus;
      setCenterScalar(cursor + BigInt(halfMinus));
      const hitOffset = exp.scan_symmetric_batch(halfMinus, halfPlus, 0);
      if (hitOffset >= 0) {
        const matched = cursor + BigInt(hitOffset);
        await onBurst(hitOffset + 1, matched);
        return matched;
      }
      await onBurst(rem, endKey);
    }

    return null;
  };

  return {
    simdEnabled: simd,
    memU64,
    memU32,
    setTargetWords,
    setCenterScalar,
    scanWindow,
    scanWindowAsync,
    scanSymmetricBatchRaw: exp.scan_symmetric_batch,
    exports: exp,
  };
}
