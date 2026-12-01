import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface ForegroundScanPayload {
  label: string;
  workerCount: number;
  keysPerSecond: number;
  keysChecked: number;
  progressLabel: string;
  elapsedText: string;
  foundCount: number;
}

export interface MatchNotificationPayload {
  label: string;
  address: string;
  foundCount: number;
}

export interface DeviceHardwareProfile {
  nativeAvailable: boolean;
  cpuCores: number;
  hasArmCryptoSha2: boolean;
  is64Bit: boolean;
  abi: string;
  totalRamMb: number;
  recommendedBatchSize: number;
  engineTier: string;
}

export interface NativeSliceInput {
  workerIndex: number;
  startHex: string;
  endHex: string;
  cursorHex: string;
  keysCheckedBase: number;
}

export interface NativeScanStartPayload {
  label: string;
  targetAddress: string;
  rangeStartHex: string;
  rangeEndHex: string;
  targetHash160Hex: string;
  strategy: number; // 0=LINEAR, 1=ZERO_OVERLAP, 2=RANDOM
  threadCount: number;
  batchSize: number;
  modeName: string;
  permutationSeedHex: string;
  baseKeysChecked: number;
  baseElapsedMillis: number;
  foundCount: number;
  slices: NativeSliceInput[];
}

export interface NativeWorkerSnapshot {
  workerIndex: number;
  currentHex: string;
  anchorHex: string;
  sliceStartHex: string;
  sliceEndHex: string;
  nextCursorHex: string;
  keysChecked: number;
}

export interface NativeScanSnapshot {
  running: boolean;
  matchFound: boolean;
  completedNoMatch: boolean;
  stopped: boolean;
  totalKeysChecked: number;
  keysPerSecond: number;
  elapsedMillis: number;
  matchedHex: string;
  visitedBucketsCount: number;
  visitedBuckets: number[];
  workers: NativeWorkerSnapshot[];
}

export interface NativeMatchEvent {
  matchedHex: string;
  wifCompressed?: string;
  totalKeysChecked: number;
  elapsedMillis: number;
  snapshotJson?: string;
}

export interface NativeCompleteEvent {
  stopped: boolean;
  totalKeysChecked: number;
  elapsedMillis: number;
  snapshotJson?: string;
}

interface NativeScannerPluginInterface {
  getDeviceHardwareProfile(): Promise<DeviceHardwareProfile>;
  startNativeScan(options: NativeScanStartPayload): Promise<{ started: boolean; reason?: string }>;
  getNativeScanSnapshot(): Promise<{ json: string }>;
  stopNativeScan(): Promise<void>;
  startForegroundScan(options: ForegroundScanPayload): Promise<void>;
  updateNotification(options: ForegroundScanPayload): Promise<void>;
  stopForegroundScan(): Promise<void>;
  notifyMatchFound(options: MatchNotificationPayload): Promise<void>;
  saveFoundKeys(options: { json: string }): Promise<{ saved: boolean }>;
  loadFoundKeys(): Promise<{ json: string }>;
  saveCheckpointNative(options: { json: string }): Promise<{ saved: boolean }>;
  loadCheckpointNative(): Promise<{ json: string }>;
  clearCheckpointNative(): Promise<void>;
  addListener(
    eventName: 'stopRequested',
    listenerFunc: (data: { reason?: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeMatch',
    listenerFunc: (data: NativeMatchEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeComplete',
    listenerFunc: (data: NativeCompleteEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NativeScanner = registerPlugin<NativeScannerPluginInterface>('NativeScanner');

export function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function getDeviceHardwareProfile(): Promise<DeviceHardwareProfile | null> {
  if (!isNativeAndroid()) return null;
  try {
    return await NativeScanner.getDeviceHardwareProfile();
  } catch {
    return null;
  }
}

export async function startNativeScanEngine(
  payload: NativeScanStartPayload
): Promise<{ started: boolean; reason?: string }> {
  if (!isNativeAndroid()) {
    return { started: false, reason: 'not_native_android' };
  }
  try {
    return await NativeScanner.startNativeScan(payload);
  } catch (err) {
    return {
      started: false,
      reason: err instanceof Error ? err.message : 'native_call_failed',
    };
  }
}

export async function getNativeScanSnapshot(): Promise<NativeScanSnapshot | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await NativeScanner.getNativeScanSnapshot();
    if (!res?.json) return null;
    return JSON.parse(res.json) as NativeScanSnapshot;
  } catch {
    return null;
  }
}

export async function stopNativeScanEngine(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.stopNativeScan();
  } catch {
    // Ignore stop errors
  }
}

export async function subscribeNativeMatch(
  onMatch: (event: NativeMatchEvent) => void
): Promise<() => void> {
  if (!isNativeAndroid()) return () => {};
  try {
    const handle = await NativeScanner.addListener('nativeMatch', onMatch);
    return () => {
      void handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export async function subscribeNativeComplete(
  onComplete: (event: NativeCompleteEvent) => void
): Promise<() => void> {
  if (!isNativeAndroid()) return () => {};
  try {
    const handle = await NativeScanner.addListener('nativeComplete', onComplete);
    return () => {
      void handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export async function startNativeForegroundScan(payload: ForegroundScanPayload): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.startForegroundScan(payload);
  } catch {
    // Graceful no-op if native plugin unavailable
  }
}

export async function updateNativeForegroundNotification(
  payload: ForegroundScanPayload
): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.updateNotification(payload);
  } catch {
    // Ignore transient notification update errors
  }
}

export async function stopNativeForegroundScan(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.stopForegroundScan();
  } catch {
    // Ignore stop errors
  }
}

export async function notifyNativeMatchFound(payload: MatchNotificationPayload): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.notifyMatchFound(payload);
  } catch {
    // Ignore alert errors
  }
}

export async function saveFoundKeysNative(json: string): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await NativeScanner.saveFoundKeys({ json });
    return Boolean(res?.saved);
  } catch {
    return false;
  }
}

export async function loadFoundKeysNative(): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await NativeScanner.loadFoundKeys();
    return typeof res?.json === 'string' ? res.json : null;
  } catch {
    return null;
  }
}

export async function saveCheckpointToNative(json: string): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await NativeScanner.saveCheckpointNative({ json });
    return Boolean(res?.saved);
  } catch {
    return false;
  }
}

export async function loadCheckpointFromNative(): Promise<string | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await NativeScanner.loadCheckpointNative();
    return typeof res?.json === 'string' && res.json.length > 0 ? res.json : null;
  } catch {
    return null;
  }
}

export async function clearCheckpointNative(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await NativeScanner.clearCheckpointNative();
  } catch {
    // Ignore clear errors
  }
}

export async function subscribeNativeStopRequested(
  onStop: () => void
): Promise<() => void> {
  if (!isNativeAndroid()) {
    return () => {};
  }
  try {
    const handle = await NativeScanner.addListener('stopRequested', () => {
      onStop();
    });
    return () => {
      void handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}
