import { sanitizeLoadedCheckpoint } from '../domain/checkpoint';
import type {
  AutoSaveIntervalSeconds,
  FoundKeyRecord,
  Puzzle,
  ScanCheckpoint,
  ScanHistoryEntry,
  UserPreferences,
} from '../domain/models';
import {
  clearCheckpointNative,
  loadCheckpointFromNative,
  loadFoundKeysNative,
  saveCheckpointToNative,
  saveFoundKeysNative,
} from '../services/nativeScannerBridge';
import {
  mergeFoundKeys,
  mergeHistoryEntries,
  parseFoundKeysJson,
  synchronizeVaultAndHistory,
} from './vaultMerge';

const KEYS = {
  PREFS: 'btc_puzzle_offline:prefs_v1',
  CUSTOM_PUZZLES: 'btc_puzzle_offline:custom_puzzles_v1',
  HISTORY: 'btc_puzzle_offline:scan_history_v1',
  CHECKPOINT: 'btc_puzzle_offline:scan_checkpoint_v1',
  FOUND_VAULT: 'btc_puzzle_offline:found_keys_vault_v1',
};

const IDB_NAME = 'btc_puzzle_offline_durable_db';
const IDB_VERSION = 1;
const IDB_STORE = 'kv_store';

function isValidAutoSaveInterval(val: unknown): val is AutoSaveIntervalSeconds {
  return val === 5 || val === 10 || val === 30 || val === 60;
}

export function getDefaultPreferences(maxCores: number): UserPreferences {
  const fullCores = Math.max(1, maxCores);
  return {
    themePreference: 'SYSTEM',
    defaultMode: 'ULTRA',
    defaultStrategy: 'LINEAR',
    defaultWorkerCount: fullCores,
    authorizationConfirmed: false,
    autoSaveIntervalSeconds: 5,
    useWebGpu: true,
  };
}

export function loadPreferences(maxCores: number): UserPreferences {
  const fallback = getDefaultPreferences(maxCores);
  try {
    const raw = window.localStorage.getItem(KEYS.PREFS);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return {
      themePreference:
        parsed.themePreference === 'LIGHT' ||
        parsed.themePreference === 'DARK' ||
        parsed.themePreference === 'SYSTEM'
          ? parsed.themePreference
          : fallback.themePreference,
      defaultMode:
        parsed.defaultMode === 'NORMAL' ||
        parsed.defaultMode === 'TURBO' ||
        parsed.defaultMode === 'ULTRA'
          ? parsed.defaultMode
          : fallback.defaultMode,
      defaultStrategy:
        parsed.defaultStrategy === 'LINEAR' ||
        parsed.defaultStrategy === 'RANDOM' ||
        parsed.defaultStrategy === 'ZERO_OVERLAP'
          ? parsed.defaultStrategy
          : fallback.defaultStrategy,
      defaultWorkerCount:
        typeof parsed.defaultWorkerCount === 'number' &&
        Number.isFinite(parsed.defaultWorkerCount)
          ? Math.max(1, Math.min(Math.round(parsed.defaultWorkerCount), maxCores))
          : fallback.defaultWorkerCount,
      authorizationConfirmed: Boolean(parsed.authorizationConfirmed),
      autoSaveIntervalSeconds: isValidAutoSaveInterval(parsed.autoSaveIntervalSeconds)
        ? parsed.autoSaveIntervalSeconds
        : fallback.autoSaveIntervalSeconds,
      useWebGpu:
        typeof parsed.useWebGpu === 'boolean' ? parsed.useWebGpu : fallback.useWebGpu,
    };
  } catch {
    return fallback;
  }
}

export function savePreferences(prefs: UserPreferences): void {
  try {
    window.localStorage.setItem(KEYS.PREFS, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function loadCustomPuzzles(): Puzzle[] {
  try {
    const raw = window.localStorage.getItem(KEYS.CUSTOM_PUZZLES);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => ({
      id: Number(item.id),
      title: String(item.title),
      address: String(item.address),
      balanceBtc: String(item.balanceBtc ?? '0.00'),
      startHex: String(item.startHex),
      endHex: String(item.endHex),
      source: 'USER_CUSTOM' as const,
    }));
  } catch {
    return [];
  }
}

export function saveCustomPuzzles(puzzles: Puzzle[]): void {
  try {
    const customOnly = puzzles.filter((p) => p.source === 'USER_CUSTOM');
    window.localStorage.setItem(KEYS.CUSTOM_PUZZLES, JSON.stringify(customOnly));
  } catch {
    // Ignore quota errors cleanly
  }
}

// --- IndexedDB Durable Layer ---

function openDurableDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDurableDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openDurableDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openDurableDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

// --- Found Keys Power-Off-Safe Vault ---

export function loadFoundKeys(): FoundKeyRecord[] {
  try {
    const raw = window.localStorage.getItem(KEYS.FOUND_VAULT);
    return parseFoundKeysJson(raw);
  } catch {
    return [];
  }
}

export function saveFoundKeysSync(records: FoundKeyRecord[]): void {
  const clean = mergeFoundKeys(records);
  const json = JSON.stringify(clean);
  try {
    window.localStorage.setItem(KEYS.FOUND_VAULT, json);
  } catch {
    // Ignore quota errors
  }
  void idbSet(KEYS.FOUND_VAULT, clean);
  void saveFoundKeysNative(json);
}

export async function persistFoundKeyDurable(record: FoundKeyRecord): Promise<FoundKeyRecord[]> {
  const currentLocal = loadFoundKeys();
  const merged = mergeFoundKeys([record], currentLocal);
  const json = JSON.stringify(merged);
  try {
    window.localStorage.setItem(KEYS.FOUND_VAULT, json);
  } catch {
    // Ignore quota errors
  }
  await Promise.all([
    idbSet(KEYS.FOUND_VAULT, merged),
    saveFoundKeysNative(json),
  ]);
  return merged;
}

export async function removeFoundKeyDurable(id: string): Promise<FoundKeyRecord[]> {
  const current = loadFoundKeys();
  const next = current.filter((item) => item.id !== id);
  const json = JSON.stringify(next);
  try {
    window.localStorage.setItem(KEYS.FOUND_VAULT, json);
  } catch {
    // Ignore
  }
  await Promise.all([
    idbSet(KEYS.FOUND_VAULT, next),
    saveFoundKeysNative(json),
  ]);
  return next;
}

// --- History ---

export function loadHistory(): ScanHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(KEYS.HISTORY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return mergeHistoryEntries(parsed as ScanHistoryEntry[]);
  } catch {
    return [];
  }
}

export function saveHistory(entries: ScanHistoryEntry[]): void {
  const merged = mergeHistoryEntries(entries);
  try {
    window.localStorage.setItem(KEYS.HISTORY, JSON.stringify(merged));
  } catch {
    // Ignore quota errors cleanly
  }
  void idbSet(KEYS.HISTORY, merged);
}

// --- Checkpoints ---

export function loadCheckpoint(): ScanCheckpoint | null {
  try {
    const raw = window.localStorage.getItem(KEYS.CHECKPOINT);
    if (!raw) return null;
    return sanitizeLoadedCheckpoint(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveCheckpoint(checkpoint: ScanCheckpoint): void {
  const json = JSON.stringify(checkpoint);
  try {
    window.localStorage.setItem(KEYS.CHECKPOINT, json);
  } catch {
    // Ignore quota errors cleanly
  }
  void idbSet(KEYS.CHECKPOINT, checkpoint);
  void saveCheckpointToNative(json);
}

export function clearCheckpoint(): void {
  try {
    window.localStorage.removeItem(KEYS.CHECKPOINT);
  } catch {
    // Ignore storage errors cleanly
  }
  void idbDelete(KEYS.CHECKPOINT);
  void clearCheckpointNative();
}

/**
 * Hydrates found keys, history, and checkpoints from all 3 durable layers
 * (localStorage, IndexedDB, and Android Native synchronous file/prefs) on startup.
 */
export async function hydrateDurableState(): Promise<{
  foundKeys: FoundKeyRecord[];
  history: ScanHistoryEntry[];
  checkpoint: ScanCheckpoint | null;
}> {
  const localVault = loadFoundKeys();
  const localHistory = loadHistory();
  const localCheckpoint = loadCheckpoint();

  const [idbVaultRaw, idbHistoryRaw, idbCheckpointRaw, nativeVaultJson, nativeCheckpointJson] =
    await Promise.all([
      idbGet<unknown[]>(KEYS.FOUND_VAULT),
      idbGet<ScanHistoryEntry[]>(KEYS.HISTORY),
      idbGet<unknown>(KEYS.CHECKPOINT),
      loadFoundKeysNative(),
      loadCheckpointFromNative(),
    ]);

  const idbVault = Array.isArray(idbVaultRaw)
    ? parseFoundKeysJson(JSON.stringify(idbVaultRaw))
    : [];
  const nativeVault = parseFoundKeysJson(nativeVaultJson);
  const idbHistory = Array.isArray(idbHistoryRaw) ? idbHistoryRaw : [];

  const { foundKeys, history } = synchronizeVaultAndHistory(
    [localVault, idbVault, nativeVault],
    [localHistory, idbHistory]
  );

  const idbCheckpoint = sanitizeLoadedCheckpoint(idbCheckpointRaw);
  let nativeCheckpoint: ScanCheckpoint | null = null;
  if (nativeCheckpointJson) {
    try {
      nativeCheckpoint = sanitizeLoadedCheckpoint(JSON.parse(nativeCheckpointJson));
    } catch {
      nativeCheckpoint = null;
    }
  }

  const candidates = [localCheckpoint, idbCheckpoint, nativeCheckpoint].filter(
    (cp): cp is ScanCheckpoint => cp !== null
  );
  candidates.sort((a, b) => b.savedAtMillis - a.savedAtMillis);
  const checkpoint = candidates[0] ?? null;

  // Backfill any recovered data back into all stores so they stay synchronized
  if (foundKeys.length > 0) {
    const json = JSON.stringify(foundKeys);
    try {
      window.localStorage.setItem(KEYS.FOUND_VAULT, json);
    } catch {
      // Ignore
    }
    void idbSet(KEYS.FOUND_VAULT, foundKeys);
    void saveFoundKeysNative(json);
  }

  if (history.length > 0) {
    try {
      window.localStorage.setItem(KEYS.HISTORY, JSON.stringify(history));
    } catch {
      // Ignore
    }
    void idbSet(KEYS.HISTORY, history);
  }

  if (checkpoint) {
    const json = JSON.stringify(checkpoint);
    try {
      window.localStorage.setItem(KEYS.CHECKPOINT, json);
    } catch {
      // Ignore
    }
    void idbSet(KEYS.CHECKPOINT, checkpoint);
    void saveCheckpointToNative(json);
  }

  return { foundKeys, history, checkpoint };
}
