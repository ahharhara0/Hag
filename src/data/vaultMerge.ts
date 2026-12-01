import type { FoundKeyRecord, ScanHistoryEntry } from '../domain/models';

const MAX_HISTORY_ENTRIES = 200;

export function sanitizeFoundKeyRecord(raw: unknown): FoundKeyRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<FoundKeyRecord>;
  if (
    typeof obj.address !== 'string' ||
    !obj.address.trim() ||
    typeof obj.privateKeyHex !== 'string' ||
    !/^[0-9a-fA-F]{1,64}$/.test(obj.privateKeyHex.trim()) ||
    typeof obj.wifCompressed !== 'string' ||
    !obj.wifCompressed.trim()
  ) {
    return null;
  }

  const normalizedHex = obj.privateKeyHex.trim().toLowerCase().padStart(64, '0');
  const foundAtMillis =
    typeof obj.foundAtMillis === 'number' && Number.isFinite(obj.foundAtMillis)
      ? obj.foundAtMillis
      : Date.now();

  return {
    id:
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : `${foundAtMillis}-${normalizedHex.slice(-8)}`,
    foundAtMillis,
    label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : 'Matched Key',
    address: obj.address.trim(),
    privateKeyHex: normalizedHex,
    wifCompressed: obj.wifCompressed.trim(),
    startHex: typeof obj.startHex === 'string' ? obj.startHex.trim() : '',
    endHex: typeof obj.endHex === 'string' ? obj.endHex.trim() : '',
    strategyName: typeof obj.strategyName === 'string' ? obj.strategyName : undefined,
    keysChecked:
      typeof obj.keysChecked === 'number' && Number.isFinite(obj.keysChecked)
        ? obj.keysChecked
        : undefined,
  };
}

export function parseFoundKeysJson(json: string | null | undefined): FoundKeyRecord[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const results: FoundKeyRecord[] = [];
    for (const item of parsed) {
      const sanitized = sanitizeFoundKeyRecord(item);
      if (sanitized) results.push(sanitized);
    }
    return results;
  } catch {
    return [];
  }
}

export function mergeFoundKeys(...lists: FoundKeyRecord[][]): FoundKeyRecord[] {
  const bySignature = new Map<string, FoundKeyRecord>();

  for (const list of lists) {
    for (const item of list) {
      const clean = sanitizeFoundKeyRecord(item);
      if (!clean) continue;
      const sig = `${clean.address}:${clean.privateKeyHex}`;
      const existing = bySignature.get(sig);
      if (!existing) {
        bySignature.set(sig, clean);
      } else {
        bySignature.set(sig, {
          ...existing,
          ...clean,
          foundAtMillis: Math.max(existing.foundAtMillis, clean.foundAtMillis),
          keysChecked: clean.keysChecked ?? existing.keysChecked,
          strategyName: clean.strategyName ?? existing.strategyName,
          startHex: clean.startHex || existing.startHex,
          endHex: clean.endHex || existing.endHex,
        });
      }
    }
  }

  return Array.from(bySignature.values()).sort((a, b) => b.foundAtMillis - a.foundAtMillis);
}

export function extractFoundKeysFromHistory(history: ScanHistoryEntry[]): FoundKeyRecord[] {
  const extracted: FoundKeyRecord[] = [];
  for (const entry of history) {
    if (entry.outcome !== 'MATCH_FOUND') continue;
    if (!entry.foundPrivateKeyHex || !entry.foundWifCompressed) continue;
    const rec = sanitizeFoundKeyRecord({
      id: `vault-${entry.id}`,
      foundAtMillis: entry.timestampMillis,
      label: entry.label,
      address: entry.targetAddress,
      privateKeyHex: entry.foundPrivateKeyHex,
      wifCompressed: entry.foundWifCompressed,
      startHex: entry.startHex,
      endHex: entry.endHex,
      strategyName: entry.strategyName,
      keysChecked: entry.keysChecked,
    });
    if (rec) extracted.push(rec);
  }
  return extracted;
}

export function mergeHistoryEntries(...lists: ScanHistoryEntry[][]): ScanHistoryEntry[] {
  const byId = new Map<string, ScanHistoryEntry>();
  for (const list of lists) {
    for (const entry of list) {
      if (!entry || typeof entry.id !== 'string' || typeof entry.targetAddress !== 'string') {
        continue;
      }
      const existing = byId.get(entry.id);
      if (!existing) {
        byId.set(entry.id, entry);
      } else {
        byId.set(entry.id, {
          ...existing,
          ...entry,
          foundPrivateKeyHex: entry.foundPrivateKeyHex ?? existing.foundPrivateKeyHex,
          foundWifCompressed: entry.foundWifCompressed ?? existing.foundWifCompressed,
        });
      }
    }
  }

  const sorted = Array.from(byId.values()).sort((a, b) => b.timestampMillis - a.timestampMillis);
  // Never drop MATCH_FOUND entries even if history exceeds MAX_HISTORY_ENTRIES
  const matches = sorted.filter((e) => e.outcome === 'MATCH_FOUND');
  const others = sorted.filter((e) => e.outcome !== 'MATCH_FOUND');
  const remainingSlots = Math.max(0, MAX_HISTORY_ENTRIES - matches.length);
  return [...matches, ...others.slice(0, remainingSlots)].sort(
    (a, b) => b.timestampMillis - a.timestampMillis
  );
}

/**
 * Ensures every MATCH_FOUND entry in history carries its found key details if present in vault,
 * and every matched history entry is also present in the vault.
 */
export function synchronizeVaultAndHistory(
  vaultLists: FoundKeyRecord[][],
  historyLists: ScanHistoryEntry[][]
): { foundKeys: FoundKeyRecord[]; history: ScanHistoryEntry[] } {
  const mergedHistory = mergeHistoryEntries(...historyLists);
  const fromHistory = extractFoundKeysFromHistory(mergedHistory);
  const mergedVault = mergeFoundKeys(...vaultLists, fromHistory);

  const vaultByAddress = new Map<string, FoundKeyRecord>();
  for (const rec of mergedVault) {
    if (!vaultByAddress.has(rec.address)) {
      vaultByAddress.set(rec.address, rec);
    }
  }

  const enrichedHistory = mergedHistory.map((entry) => {
    if (
      entry.outcome === 'MATCH_FOUND' &&
      (!entry.foundPrivateKeyHex || !entry.foundWifCompressed)
    ) {
      const match = vaultByAddress.get(entry.targetAddress);
      if (match) {
        return {
          ...entry,
          foundPrivateKeyHex: match.privateKeyHex,
          foundWifCompressed: match.wifCompressed,
        };
      }
    }
    return entry;
  });

  return {
    foundKeys: mergedVault,
    history: enrichedHistory,
  };
}

export function clearNonMatchHistory(entries: ScanHistoryEntry[]): ScanHistoryEntry[] {
  return entries.filter((e) => e.outcome === 'MATCH_FOUND');
}
