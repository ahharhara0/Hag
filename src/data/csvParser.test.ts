import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeP2pkhAddressToHash160 } from '../crypto/bitcoinAddressCodec';
import { loadBundledPuzzles } from './bundledPuzzles';
import { parsePuzzleCsv } from './csvParser';

test('parses valid CSV rows and skips malformed rows', () => {
  const csv = [
    'id,title,address,balanceBTC,startHex,endHex',
    '10,Puzzle 10,1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe,0.00,200,3ff',
    'bad,row,only',
    '11,Puzzle 11,1PgQVLmst3Z314JrQn5TNiys8Hc38TcXJu,0.00,0x400,0x7ff',
  ].join('\n');

  const result = parsePuzzleCsv(csv, 'BUNDLED_ARCHIVE');

  assert.equal(result.puzzles.length, 2);
  assert.equal(result.skippedRows, 1);
  assert.equal(result.puzzles[1].startHex, '400');
  assert.equal(result.puzzles[1].source, 'BUNDLED_ARCHIVE');
});

test('all bundled puzzles have valid Base58Check P2PKH addresses and ordered hex ranges', () => {
  const puzzles = loadBundledPuzzles();
  assert.ok(puzzles.length >= 20);
  for (const puzzle of puzzles) {
    const hash = decodeP2pkhAddressToHash160(puzzle.address);
    assert.equal(hash.length, 20, `Expected 20-byte hash for puzzle #${puzzle.id}`);
    const start = BigInt(`0x${puzzle.startHex}`);
    const end = BigInt(`0x${puzzle.endHex}`);
    assert.ok(start <= end, `Invalid range on puzzle #${puzzle.id}`);
  }
});
