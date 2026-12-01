import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURVE_ORDER,
  decodeP2pkhAddressToHash160,
  deriveCompressedHash160,
  deriveCompressedP2pkhAddress,
  deriveCompressedWif,
  isValidPrivateScalar,
} from './bitcoinAddressCodec';
import { scanSubRange } from './incrementalKeyScanner';

test('derives standard secp256k1 compressed P2PKH addresses and WIFs', () => {
  assert.equal(deriveCompressedP2pkhAddress(1n), '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH');
  assert.equal(deriveCompressedWif(1n), 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn');

  assert.equal(deriveCompressedP2pkhAddress(2n), '1cMh228HTCiwS8ZsaakH8A8wze1JR5ZsP');
  assert.equal(deriveCompressedWif(2n), 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU74NMTptX4');

  assert.equal(deriveCompressedP2pkhAddress(3n), '1CUNEBjYrCn2y1SdiUMohaKUi4wpP326Lb');
});

test('decodes valid P2PKH address to 20-byte hash160', () => {
  const target = '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH';
  const decoded = decodeP2pkhAddressToHash160(target);
  assert.equal(decoded.length, 20);
  assert.deepEqual(decoded, deriveCompressedHash160(1n));
});

test('rejects invalid Base58Check checksum and non-P2PKH addresses', () => {
  assert.throws(() => decodeP2pkhAddressToHash160('1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMJ'));
  assert.throws(() => decodeP2pkhAddressToHash160('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'));
});

test('rejects scalars outside 1 to N - 1', () => {
  assert.equal(isValidPrivateScalar(0n), false);
  assert.equal(isValidPrivateScalar(-1n), false);
  assert.equal(isValidPrivateScalar(CURVE_ORDER), false);
  assert.equal(isValidPrivateScalar(CURVE_ORDER - 1n), true);
});

test('incremental key scanner finds target in small range and matches Puzzle 10 vector', () => {
  const targetKey = 42n;
  const targetHash160 = deriveCompressedHash160(targetKey);
  let reportedCount = 0;

  const found = scanSubRange({
    startKey: 35n,
    endKey: 50n,
    targetHash160,
    shouldStop: () => false,
    onBatchProcessed: (delta) => {
      reportedCount += delta;
    },
  });

  assert.equal(found, targetKey);
  assert.ok(reportedCount > 0);

  // Verify Puzzle 10 known solution 0x202 = 514
  const puzzle10Hash = decodeP2pkhAddressToHash160('1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe');
  const foundPuzzle10 = scanSubRange({
    startKey: 0x200n,
    endKey: 0x3ffn,
    targetHash160: puzzle10Hash,
    shouldStop: () => false,
  });
  assert.equal(foundPuzzle10, 0x202n);
});
