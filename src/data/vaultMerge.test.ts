import assert from 'node:assert/strict';
import test from 'node:test';
import { getDefaultPreferences } from './storage';
import {
  clearNonMatchHistory,
  mergeFoundKeys,
  mergeHistoryEntries,
  parseFoundKeysJson,
  sanitizeFoundKeyRecord,
  synchronizeVaultAndHistory,
} from './vaultMerge';
import type { FoundKeyRecord, ScanHistoryEntry } from '../domain/models';

test('getDefaultPreferences uses full device CPU cores and ULTRA mode by default', () => {
  const prefs8 = getDefaultPreferences(8);
  assert.equal(prefs8.defaultMode, 'ULTRA');
  assert.equal(prefs8.defaultWorkerCount, 8);
  assert.equal(prefs8.autoSaveIntervalSeconds, 5);

  const prefs1 = getDefaultPreferences(0);
  assert.equal(prefs1.defaultWorkerCount, 1);
});

test('sanitizeFoundKeyRecord normalizes hex and rejects invalid entries', () => {
  assert.equal(sanitizeFoundKeyRecord(null), null);
  assert.equal(sanitizeFoundKeyRecord({ address: '1abc', privateKeyHex: 'zzzz', wifCompressed: 'Kw' }), null);

  const rec = sanitizeFoundKeyRecord({
    address: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
    privateKeyHex: '202',
    wifCompressed: 'KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU76RN12345',
    foundAtMillis: 1700000000000,
    label: '#10 · Puzzle 10',
  });
  assert.ok(rec);
  assert.equal(rec.privateKeyHex.length, 64);
  assert.ok(rec.privateKeyHex.endsWith('0202'));
  assert.equal(rec.label, '#10 · Puzzle 10');
});

test('mergeFoundKeys deduplicates across storage layers by address + privateKeyHex', () => {
  const local: FoundKeyRecord[] = [
    {
      id: 'local-1',
      foundAtMillis: 1000,
      label: 'Puzzle 10',
      address: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
      privateKeyHex: '202',
      wifCompressed: 'KwDi123',
      startHex: '200',
      endHex: '3ff',
    },
  ];
  const nativeVault = parseFoundKeysJson(
    JSON.stringify([
      {
        id: 'native-1',
        foundAtMillis: 2000,
        label: '#10 · Puzzle 10',
        address: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
        privateKeyHex: '0000000000000000000000000000000000000000000000000000000000000202',
        wifCompressed: 'KwDi123',
        startHex: '200',
        endHex: '3ff',
        keysChecked: 512,
      },
    ])
  );

  const merged = mergeFoundKeys(local, nativeVault);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].foundAtMillis, 2000);
  assert.equal(merged[0].keysChecked, 512);
});

test('synchronizeVaultAndHistory keeps Vault and History consistent and clearNonMatchHistory protects matches', () => {
  const matchEntry: ScanHistoryEntry = {
    id: 'run-match',
    timestampMillis: 5000,
    label: '#10 · Puzzle 10',
    targetAddress: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
    startHex: '200',
    endHex: '3ff',
    modeName: 'Ultra',
    workerCount: 8,
    keysChecked: 3,
    durationMillis: 12,
    outcome: 'MATCH_FOUND',
    source: 'BUNDLED_ARCHIVE',
    note: 'Matched',
    foundPrivateKeyHex: '0000000000000000000000000000000000000000000000000000000000000202',
    foundWifCompressed: 'KwDiWifTest',
  };

  const stoppedEntry: ScanHistoryEntry = {
    id: 'run-stop',
    timestampMillis: 6000,
    label: 'Stopped scan',
    targetAddress: '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
    startHex: '1',
    endHex: 'ff',
    modeName: 'Ultra',
    workerCount: 8,
    keysChecked: 100,
    durationMillis: 50,
    outcome: 'STOPPED',
    source: 'USER_CUSTOM',
    note: 'Stopped',
  };

  const synced = synchronizeVaultAndHistory([], [[stoppedEntry, matchEntry]]);
  assert.equal(synced.foundKeys.length, 1);
  assert.equal(synced.foundKeys[0].wifCompressed, 'KwDiWifTest');

  const cleared = clearNonMatchHistory(synced.history);
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].id, 'run-match');
});

test('mergeHistoryEntries never drops MATCH_FOUND entries beyond 200 run cap', () => {
  const matchEntry: ScanHistoryEntry = {
    id: 'old-match',
    timestampMillis: 10,
    label: 'Important Match',
    targetAddress: '1LeBZP5QCwwgXRtmVUvTVrraqPUokyLHqe',
    startHex: '200',
    endHex: '3ff',
    modeName: 'Ultra',
    workerCount: 8,
    keysChecked: 3,
    durationMillis: 5,
    outcome: 'MATCH_FOUND',
    source: 'BUNDLED_ARCHIVE',
    note: 'Matched',
    foundPrivateKeyHex: '0000000000000000000000000000000000000000000000000000000000000202',
    foundWifCompressed: 'KwDiWifTest',
  };

  const lotsOfStopped: ScanHistoryEntry[] = Array.from({ length: 220 }, (_, i) => ({
    id: `stop-${i}`,
    timestampMillis: 1000 + i,
    label: `Run ${i}`,
    targetAddress: '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
    startHex: '1',
    endHex: 'ff',
    modeName: 'Ultra',
    workerCount: 4,
    keysChecked: 10,
    durationMillis: 10,
    outcome: 'STOPPED',
    source: 'USER_CUSTOM',
    note: 'Stopped',
  }));

  const merged = mergeHistoryEntries([matchEntry], lotsOfStopped);
  assert.equal(merged.length, 200);
  assert.ok(merged.some((e) => e.id === 'old-match'));
});
