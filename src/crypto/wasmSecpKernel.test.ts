import assert from 'node:assert/strict';
import test from 'node:test';
import { GENERATOR, deriveCompressedHash160 } from './bitcoinAddressCodec';
import { SECP256K1_P, targetHash160ToWords } from './fastBatchEngine';
import {
  WASM_BATCH_KEYS,
  createWasmSecpInstance,
  isWasmSimdSupported,
  readFeFromMem,
  writeFeToMem,
} from './wasmSecpKernel';

function modP(x: bigint): bigint {
  const r = x % SECP256K1_P;
  return r >= 0n ? r : r + SECP256K1_P;
}

function modPowP(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = modP(base);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = modP(result * b);
    b = modP(b * b);
    e >>= 1n;
  }
  return result;
}

test('WASM SIMD v128 module validates in current runtime', () => {
  assert.equal(isWasmSimdSupported(), true);
});

test('WASM 9x29-bit field arithmetic matches BigInt mod p on boundary & random values', () => {
  const inst = createWasmSecpInstance();
  const A = 0x5c000;
  const B = 0x5c080;
  const OUT = 0x5c100;

  const g = GENERATOR.toAffine();
  const samples: bigint[] = [
    0n,
    1n,
    2n,
    SECP256K1_P - 1n,
    SECP256K1_P - 2n,
    g.x,
    g.y,
    0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2en,
    0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffff7ffffe17n,
    0x123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0n,
  ];

  for (const x of samples) {
    for (const y of samples) {
      writeFeToMem(inst.memU64, A, x);
      writeFeToMem(inst.memU64, B, y);

      inst.exports.fe_add(OUT, A, B);
      assert.equal(readFeFromMem(inst.memU64, OUT), modP(x + y), `fe_add(${x},${y})`);

      inst.exports.fe_sub(OUT, A, B);
      assert.equal(readFeFromMem(inst.memU64, OUT), modP(x - y), `fe_sub(${x},${y})`);

      inst.exports.fe_mul(OUT, A, B);
      assert.equal(readFeFromMem(inst.memU64, OUT), modP(x * y), `fe_mul(${x},${y})`);
    }

    writeFeToMem(inst.memU64, A, x);
    inst.exports.fe_sqr(OUT, A);
    assert.equal(readFeFromMem(inst.memU64, OUT), modP(x * x), `fe_sqr(${x})`);

    if (x !== 0n) {
      inst.exports.fe_inv(OUT, A);
      assert.equal(readFeFromMem(inst.memU64, OUT), modPowP(x, SECP256K1_P - 2n), `fe_inv(${x})`);
    }
  }
});

test('WASM Jacobian ec_mul_g matches GENERATOR.multiply(k) across boundary and 256-bit scalars', () => {
  const inst = createWasmSecpInstance();
  const OUT_X = 64;
  const OUT_Y = 144;

  const scalars = [
    1n,
    2n,
    3n,
    15n,
    16n,
    255n,
    0x202n,
    0x3ffn,
    0x400000000000000000n,
    0xdeadbeefcafebabe1234567890abcdef1234567890abcdefn,
    0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140n,
  ];

  for (const k of scalars) {
    inst.setCenterScalar(k);
    const gotX = readFeFromMem(inst.memU64, OUT_X);
    const gotY = readFeFromMem(inst.memU64, OUT_Y);
    const expected = GENERATOR.multiply(k).toAffine();
    assert.equal(gotX, expected.x, `ec_mul_g X mismatch at k=${k.toString(16)}`);
    assert.equal(gotY, expected.y, `ec_mul_g Y mismatch at k=${k.toString(16)}`);
  }
});

test('WASM symmetric batch scanner finds targets at every alignment, multi-batch boundary, and dx=0 edge', async () => {
  const inst = createWasmSecpInstance();

  const checkFound = (start: bigint, end: bigint, targetKey: bigint) => {
    const h160 = deriveCompressedHash160(targetKey);
    const words = targetHash160ToWords(h160);
    inst.setTargetWords(words[0], words[1], words[2], words[3], words[4]);

    let reportedTotal = 0;
    const found = inst.scanWindow(start, end, undefined, (delta) => {
      reportedTotal += delta;
    });
    assert.equal(found, targetKey, `Expected ${targetKey.toString(16)} in [${start.toString(16)}, ${end.toString(16)}]`);
    assert.ok(reportedTotal >= 1);
  };

  // Puzzle #10 full range [0x200..0x3ff] (512 keys < 1025 tail path)
  checkFound(0x200n, 0x3ffn, 0x202n);
  checkFound(0x200n, 0x3ffn, 0x200n);
  checkFound(0x200n, 0x3ffn, 0x3ffn);

  // Edge startKey = 1n (triggers dx == 0 doubling slots)
  checkFound(1n, 2500n, 1n);
  checkFound(1n, 2500n, 2n);
  checkFound(1n, 2500n, 513n); // center
  checkFound(1n, 2500n, 1024n);
  checkFound(1n, 2500n, 1025n);
  checkFound(1n, 2500n, 1026n); // 2nd symmetric batch!
  checkFound(1n, 2500n, 2499n); // tail batch!

  // Multi-batch with miss & async burst
  const startBig = 0x400000000000000000n;
  const endBig = startBig + BigInt(WASM_BATCH_KEYS * 3 + 137);
  const targetHit = startBig + BigInt(WASM_BATCH_KEYS * 2 + 17);
  const hitWords = targetHash160ToWords(deriveCompressedHash160(targetHit));
  inst.setTargetWords(hitWords[0], hitWords[1], hitWords[2], hitWords[3], hitWords[4]);

  let asyncSum = 0;
  const foundAsync = await inst.scanWindowAsync(
    startBig,
    endBig,
    () => false,
    2,
    (delta) => {
      asyncSum += delta;
    }
  );
  assert.equal(foundAsync, targetHit);
  assert.ok(asyncSum > WASM_BATCH_KEYS * 2);

  // Complete miss reports exact total key count
  const missWords = targetHash160ToWords(deriveCompressedHash160(endBig + 99n));
  inst.setTargetWords(missWords[0], missWords[1], missWords[2], missWords[3], missWords[4]);
  let missCount = 0;
  const missResult = inst.scanWindow(startBig, endBig, undefined, (delta) => {
    missCount += delta;
  });
  assert.equal(missResult, null);
  assert.equal(missCount, Number(endBig - startBig + 1n));
});

test('Benchmark single-core WASM SIMD throughput', () => {
  const inst = createWasmSecpInstance();
  const start = 0x400000000000000000n;
  const count = 205000n; // 200 batches * 1025
  const missWords = targetHash160ToWords(deriveCompressedHash160(1n));
  inst.setTargetWords(missWords[0], missWords[1], missWords[2], missWords[3], missWords[4]);

  // Warmup JIT
  inst.scanWindow(start, start + BigInt(WASM_BATCH_KEYS * 10 - 1));

  const t0 = performance.now();
  const res = inst.scanWindow(start, start + count - 1n);
  const dt = performance.now() - t0;
  assert.equal(res, null);
  const kps = Math.round((Number(count) * 1000) / Math.max(0.1, dt));
  console.log(`[WASM v128 SIMD 1-core] ${Number(count).toLocaleString()} keys in ${dt.toFixed(1)} ms = ${kps.toLocaleString()} keys/sec`);
  assert.ok(kps > 100000);
});
