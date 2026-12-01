import assert from 'node:assert/strict';
import test from 'node:test';
import { splitScanRange } from './splitRange';

test('splits range evenly with remainder distributed across initial slices', () => {
  const slices = splitScanRange(1n, 10n, 4);

  assert.equal(slices.length, 4);
  assert.deepEqual([slices[0].startKey, slices[0].endKey], [1n, 3n]);
  assert.deepEqual([slices[1].startKey, slices[1].endKey], [4n, 6n]);
  assert.deepEqual([slices[2].startKey, slices[2].endKey], [7n, 8n]);
  assert.deepEqual([slices[3].startKey, slices[3].endKey], [9n, 10n]);
});

test('clamps slice count when range is smaller than worker count', () => {
  const slices = splitScanRange(5n, 6n, 8);

  assert.equal(slices.length, 2);
  assert.equal(slices[0].startKey, 5n);
  assert.equal(slices[1].endKey, 6n);
});
