export type PuzzleSource = 'BUNDLED_ACTIVE' | 'BUNDLED_ARCHIVE' | 'USER_CUSTOM';

export type PuzzleFilter = 'ALL' | 'ACTIVE_SNAPSHOT' | 'ARCHIVE' | 'CUSTOM';

export interface Puzzle {
  id: number;
  title: string;
  address: string;
  balanceBtc: string;
  startHex: string;
  endHex: string;
  source: PuzzleSource;
}

export type PerformanceModeId = 'NORMAL' | 'TURBO' | 'ULTRA';

export type SearchStrategy = 'LINEAR' | 'RANDOM' | 'ZERO_OVERLAP';

export interface PerformanceProfile {
  id: PerformanceModeId;
  displayName: string;
  description: string;
  yieldEveryBatches: number;
  yieldMillis: number;
}

export const PERFORMANCE_PROFILES: Record<PerformanceModeId, PerformanceProfile> = {
  NORMAL: {
    id: 'NORMAL',
    displayName: 'Normal',
    description: '1 worker by default, yields periodically for thermal & battery comfort',
    yieldEveryBatches: 1,
    yieldMillis: 4,
  },
  TURBO: {
    id: 'TURBO',
    displayName: 'Turbo',
    description: 'Multi-core parallel batch Montgomery arithmetic with brief cooperative yielding',
    yieldEveryBatches: 4,
    yieldMillis: 1,
  },
  ULTRA: {
    id: 'ULTRA',
    displayName: 'Ultra',
    description: '100% CPU saturation across all selected cores with zero-delay MessageChannel yielding',
    yieldEveryBatches: 0,
    yieldMillis: 0,
  },
};

export type ThemePreference = 'SYSTEM' | 'LIGHT' | 'DARK';

export type AutoSaveIntervalSeconds = 5 | 10 | 30 | 60;

export interface UserPreferences {
  themePreference: ThemePreference;
  defaultMode: PerformanceModeId;
  defaultStrategy: SearchStrategy;
  defaultWorkerCount: number;
  authorizationConfirmed: boolean;
  autoSaveIntervalSeconds: AutoSaveIntervalSeconds;
  useWebGpu: boolean;
}

export interface ScanRequest {
  label: string;
  targetAddress: string;
  targetHash160: Uint8Array;
  startKey: bigint;
  endKey: bigint;
  startHexNormalized: string;
  endHexNormalized: string;
  mode: PerformanceModeId;
  strategy: SearchStrategy;
  workerCount: number;
  source: PuzzleSource;
  totalKeys: bigint;
  useWebGpu?: boolean;
}

export interface KeyRangeSlice {
  workerIndex: number;
  startKey: bigint;
  endKey: bigint;
  logicalBlockStart?: bigint;
  logicalBlockStep?: bigint;
}

export interface WorkerCheckpoint {
  workerIndex: number;
  sliceStartHex: string;
  sliceEndHex: string;
  nextCursorHex: string;
  keysChecked: number;
}

/**
 * Non-secret progress checkpoint persisted locally so interrupted scans
 * can resume across browser reloads, tab closes, or mobile background kills.
 */
export interface ScanCheckpoint {
  id: string;
  savedAtMillis: number;
  startedAtMillis: number;
  label: string;
  targetAddress: string;
  startHex: string;
  endHex: string;
  mode: PerformanceModeId;
  strategy: SearchStrategy;
  workerCount: number;
  source: PuzzleSource;
  keysChecked: number;
  elapsedMillis: number;
  visitedBuckets: number[];
  visitedBucketsCount: number;
  permutationSeedHex?: string;
  workerCheckpoints: WorkerCheckpoint[];
}

export type ScanStatus =
  | 'IDLE'
  | 'RUNNING'
  | 'MATCH_FOUND'
  | 'COMPLETED_NO_MATCH'
  | 'STOPPED'
  | 'ERROR';

/**
 * Match details for the active verification session and durable vault.
 */
export interface SessionMatchResult {
  address: string;
  privateKeyHex: string;
  wifCompressed: string;
}

/**
 * Power-off-safe persisted record for every discovered private key match.
 * Stored across localStorage, IndexedDB, and Android native synchronous storage.
 */
export interface FoundKeyRecord {
  id: string;
  foundAtMillis: number;
  label: string;
  address: string;
  privateKeyHex: string;
  wifCompressed: string;
  startHex: string;
  endHex: string;
  strategyName?: string;
  keysChecked?: number;
}

export interface DeviceTelemetry {
  cpuCores: number;
  batteryPercent: number | null;
  isCharging: boolean;
  deviceMemoryGb: number | null;
  webGpuSupported?: boolean;
  webGpuAdapter?: string;
  nativeAvailable?: boolean;
  hasArmCryptoSha2?: boolean;
  abi?: string;
  totalRamMb?: number;
  recommendedBatchSize?: number;
  engineTier?: string;
}

export interface WorkerLiveLocation {
  workerIndex: number;
  currentHex: string;
  anchorHex: string;
  positionRatio: number;
  keysChecked: number;
  sliceStartRatio: number;
  sliceEndRatio: number;
}

export interface RandomJumpSample {
  id: string;
  workerIndex: number;
  anchorHex: string;
  positionRatio: number;
  timestampMillis: number;
}

export interface ScanSessionState {
  status: ScanStatus;
  activeLabel: string;
  targetAddress: string;
  startHex: string;
  endHex: string;
  mode: PerformanceModeId;
  strategy: SearchStrategy;
  workerCount: number;
  keysChecked: number;
  totalKeysDisplay: string;
  progressFraction: number | null;
  progressPercentLabel: string;
  keysPerSecond: number;
  elapsedMillis: number;
  lastSavedMillis: number | null;
  statusMessage: string;
  matchResult: SessionMatchResult | null;
  telemetry: DeviceTelemetry;
  workerLocations: WorkerLiveLocation[];
  visitedBuckets: number[];
  visitedBucketsCount: number;
  recentRandomJumps: RandomJumpSample[];
}

export interface ScanHistoryEntry {
  id: string;
  timestampMillis: number;
  label: string;
  targetAddress: string;
  startHex: string;
  endHex: string;
  modeName: string;
  strategyName?: string;
  workerCount: number;
  keysChecked: number;
  durationMillis: number;
  outcome: ScanStatus;
  source: PuzzleSource;
  note: string;
  foundPrivateKeyHex?: string;
  foundWifCompressed?: string;
}

export type AppRoute = 'dashboard' | 'configure' | 'library' | 'splitter' | 'history' | 'settings';
