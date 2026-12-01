import { deriveCompressedWif } from '../crypto/bitcoinAddressCodec';
import {
  choosePermutationBlockSize,
  computeTotalBlocks,
  generatePermutationSeedHex,
  getPermutedBlockBounds,
} from '../crypto/feistelPermutation';
import { isWasmSimdSupported } from '../crypto/wasmSecpKernel';
import { createWebGpuSession, probeWebGpuSupport } from '../crypto/webgpuEngine';
import { buildResumeSlices } from '../domain/checkpoint';
import {
  PERFORMANCE_PROFILES,
  type DeviceTelemetry,
  type KeyRangeSlice,
  type RandomJumpSample,
  type ScanCheckpoint,
  type ScanHistoryEntry,
  type ScanRequest,
  type ScanSessionState,
  type WorkerCheckpoint,
  type WorkerLiveLocation,
} from '../domain/models';
import {
  KEYSPACE_MAP_BUCKETS,
  computeBigIntProgressFraction,
  computeKeyspaceBucketRange,
  computeNormalizedPosition,
  formatExactProgressPercent,
  formatThroughput,
} from '../domain/progressMetrics';
import { splitScanRange } from '../domain/splitRange';
import type { WorkerIncomingMessage, WorkerOutgoingMessage } from '../workers/scanWorker';
import {
  type DeviceHardwareProfile,
  type NativeScanSnapshot,
  getDeviceHardwareProfile,
  getNativeScanSnapshot,
  isNativeAndroid,
  notifyNativeMatchFound,
  startNativeForegroundScan,
  startNativeScanEngine,
  stopNativeForegroundScan,
  stopNativeScanEngine,
  subscribeNativeComplete,
  subscribeNativeMatch,
  subscribeNativeStopRequested,
  updateNativeForegroundNotification,
} from './nativeScannerBridge';

let cachedHardwareProfile: DeviceHardwareProfile | null = null;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function formatElapsedForNotification(millis: number): string {
  const totalSec = Math.max(0, Math.floor(millis / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export async function readDeviceTelemetry(): Promise<DeviceTelemetry> {
  const browserCores = Math.max(1, navigator.hardwareConcurrency || 4);
  const deviceMemoryGb =
    typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory!
      : null;

  let batteryPercent: number | null = null;
  let isCharging = false;

  const [gpuProbe, hwProfile] = await Promise.all([
    probeWebGpuSupport(),
    getDeviceHardwareProfile(),
  ]);

  if (hwProfile) {
    cachedHardwareProfile = hwProfile;
  }

  try {
    const navWithBattery = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    if (typeof navWithBattery.getBattery === 'function') {
      const battery = await navWithBattery.getBattery();
      batteryPercent = Math.round(battery.level * 100);
      isCharging = battery.charging;
    }
  } catch {
    // Battery API unavailable or restricted
  }

  const cpuCores = Math.max(browserCores, hwProfile?.cpuCores ?? 0);
  const wasmSimd = isWasmSimdSupported();
  const engineTier = hwProfile?.nativeAvailable
    ? hwProfile.engineTier
    : gpuProbe.supported
      ? wasmSimd
        ? 'WebGPU + WASM SIMD (v128)'
        : 'WebGPU + Multi-Core WASM'
      : wasmSimd
        ? 'WASM SIMD (v128) + Web Workers'
        : 'Multi-Core WASM Workers';

  return {
    cpuCores,
    batteryPercent,
    isCharging,
    deviceMemoryGb,
    webGpuSupported: gpuProbe.supported,
    webGpuAdapter: gpuProbe.adapterLabel,
    nativeAvailable: hwProfile?.nativeAvailable ?? false,
    hasArmCryptoSha2: hwProfile?.hasArmCryptoSha2 ?? false,
    abi: hwProfile?.abi,
    totalRamMb: hwProfile?.totalRamMb,
    recommendedBatchSize: hwProfile?.recommendedBatchSize,
    engineTier,
  };
}

export interface ScanCallbacks {
  onStateChange: (updater: (prev: ScanSessionState) => ScanSessionState) => void;
  onCompleteRecord: (entry: ScanHistoryEntry) => void;
  onStoppedCheckpoint?: (checkpoint: ScanCheckpoint) => void;
  getFoundCount?: () => number;
}

export class ScanCoordinator {
  private workers: Worker[] = [];
  private monitorTimer: number | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private isStopping = false;
  private active = false;
  private nativeEngineActive = false;
  private snapshotBuilder: (() => ScanCheckpoint) | null = null;
  private gpuAbortFlag = false;
  private unsubNativeStop: (() => void) | null = null;
  private unsubNativeMatch: (() => void) | null = null;
  private unsubNativeComplete: (() => void) | null = null;

  getCheckpointSnapshot(): ScanCheckpoint | null {
    if (!this.active || !this.snapshotBuilder) return null;
    return this.snapshotBuilder();
  }

  start(request: ScanRequest, callbacks: ScanCallbacks, resumeFrom?: ScanCheckpoint): void {
    if (this.active) return;
    this.active = true;
    this.isStopping = false;
    this.nativeEngineActive = false;
    this.gpuAbortFlag = false;

    const startTime = performance.now();
    const wallStart = Date.now();
    const startedAtMillis = resumeFrom ? resumeFrom.startedAtMillis : wallStart;
    const checkpointId = resumeFrom
      ? resumeFrom.id
      : `${wallStart}-${Math.random().toString(36).slice(2, 8)}`;

    const profile = PERFORMANCE_PROFILES[request.mode];
    const isRandom = request.strategy === 'RANDOM';
    const isZeroOverlap = request.strategy === 'ZERO_OVERLAP';
    const isRandomLike = isRandom || isZeroOverlap;
    const strategyLabel = isZeroOverlap ? 'Zero-Overlap' : isRandom ? 'Random' : 'Linear';

    const permutationSeedHex = isZeroOverlap
      ? resumeFrom?.permutationSeedHex || generatePermutationSeedHex()
      : undefined;

    const useDynamicLinear =
      !resumeFrom && request.strategy === 'LINEAR' && request.totalKeys > 524_288n;

    let dynamicChunkSize = 262_144n;
    let sharedLinearHead = request.startKey;
    let sharedLinearTail = request.endKey;

    let slices: KeyRangeSlice[];
    if (resumeFrom) {
      const plan = buildResumeSlices(resumeFrom);
      slices = plan.slices;
    } else if (isZeroOverlap) {
      const step = BigInt(request.workerCount);
      slices = Array.from({ length: request.workerCount }, (_, workerIndex) => ({
        workerIndex,
        startKey: request.startKey,
        endKey: request.endKey,
        logicalBlockStart: BigInt(workerIndex),
        logicalBlockStep: step,
      }));
    } else if (isRandom) {
      slices = Array.from({ length: request.workerCount }, (_, workerIndex) => ({
        workerIndex,
        startKey: request.startKey,
        endKey: request.endKey,
      }));
    } else if (useDynamicLinear) {
      const targetChunk = request.totalKeys / BigInt(Math.max(1, request.workerCount) * 16);
      dynamicChunkSize =
        targetChunk < 262_144n
          ? 262_144n
          : targetChunk > 4_194_304n
            ? 4_194_304n
            : targetChunk;

      slices = [];
      for (let w = 0; w < request.workerCount; w++) {
        if (sharedLinearHead > sharedLinearTail) break;
        const rawEnd = sharedLinearHead + dynamicChunkSize - 1n;
        const chunkEnd = rawEnd > sharedLinearTail ? sharedLinearTail : rawEnd;
        slices.push({
          workerIndex: w,
          startKey: sharedLinearHead,
          endKey: chunkEnd,
        });
        sharedLinearHead = chunkEnd + 1n;
      }
    } else {
      slices = splitScanRange(request.startKey, request.endKey, request.workerCount);
    }

    const totalKeysDisplay = request.totalKeys.toString();
    const baseKeysChecked = resumeFrom ? resumeFrom.keysChecked : 0;
    const baseElapsedMillis = resumeFrom ? resumeFrom.elapsedMillis : 0;

    let workerSessionKeysChecked = 0;
    let nativeSessionKeysChecked = 0;
    let gpuSessionKeysChecked = 0;
    let completedWorkers = 0;
    let settled = false;

    const getSessionKeysChecked = () =>
      (this.nativeEngineActive ? nativeSessionKeysChecked : workerSessionKeysChecked) +
      gpuSessionKeysChecked;

    const workerLocations: WorkerLiveLocation[] = slices.map((slice) => ({
      workerIndex: slice.workerIndex,
      currentHex: slice.startKey.toString(16),
      anchorHex: slice.startKey.toString(16),
      positionRatio: computeNormalizedPosition(slice.startKey, request.startKey, request.endKey),
      keysChecked: 0,
      sliceStartRatio: computeNormalizedPosition(slice.startKey, request.startKey, request.endKey),
      sliceEndRatio: computeNormalizedPosition(slice.endKey, request.startKey, request.endKey),
    }));

    const workerCheckpoints: WorkerCheckpoint[] = slices.map((slice) => ({
      workerIndex: slice.workerIndex,
      sliceStartHex: slice.startKey.toString(16),
      sliceEndHex: slice.endKey.toString(16),
      nextCursorHex:
        isZeroOverlap && slice.logicalBlockStart !== undefined
          ? slice.logicalBlockStart.toString(16)
          : slice.startKey.toString(16),
      keysChecked: 0,
    }));

    const visitedBuckets =
      resumeFrom && resumeFrom.visitedBuckets.length === KEYSPACE_MAP_BUCKETS
        ? resumeFrom.visitedBuckets.map((n) => Math.max(0, Math.floor(n)))
        : new Array<number>(KEYSPACE_MAP_BUCKETS).fill(0);

    let visitedBucketsCount = visitedBuckets.reduce((acc, v) => (v > 0 ? acc + 1 : acc), 0);
    const recentRandomJumps: RandomJumpSample[] = [];
    let jumpSeq = 0;

    const markBucketSpan = (fromKey: bigint, toKey: bigint) => {
      const [b0, b1] = computeKeyspaceBucketRange(
        fromKey,
        toKey,
        request.startKey,
        request.endKey,
        KEYSPACE_MAP_BUCKETS
      );
      for (let b = b0; b <= b1; b++) {
        if (visitedBuckets[b] === 0) {
          visitedBucketsCount++;
        }
        visitedBuckets[b]++;
      }
    };

    const mergeNativeSnapshot = (snap: NativeScanSnapshot) => {
      nativeSessionKeysChecked = Math.max(0, snap.totalKeysChecked - baseKeysChecked);
      if (Array.isArray(snap.visitedBuckets) && snap.visitedBuckets.length === KEYSPACE_MAP_BUCKETS) {
        let count = 0;
        for (let i = 0; i < KEYSPACE_MAP_BUCKETS; i++) {
          if (snap.visitedBuckets[i] > 0) {
            visitedBuckets[i] = Math.max(visitedBuckets[i], snap.visitedBuckets[i]);
          }
          if (visitedBuckets[i] > 0) count++;
        }
        visitedBucketsCount = count;
      }

      if (Array.isArray(snap.workers)) {
        for (const nw of snap.workers) {
          const loc = workerLocations[nw.workerIndex];
          const wc = workerCheckpoints[nw.workerIndex];
          try {
            const curKey = BigInt(`0x${nw.currentHex || '0'}`);
            if (loc) {
              loc.currentHex = nw.currentHex;
              loc.anchorHex = nw.anchorHex;
              loc.positionRatio = computeNormalizedPosition(curKey, request.startKey, request.endKey);
              loc.keysChecked = nw.keysChecked;
            }
            if (wc) {
              if (nw.sliceStartHex) wc.sliceStartHex = nw.sliceStartHex;
              if (nw.sliceEndHex) wc.sliceEndHex = nw.sliceEndHex;
              wc.nextCursorHex = nw.nextCursorHex || wc.nextCursorHex;
              wc.keysChecked = nw.keysChecked;
            }
          } catch {
            // Ignore transient hex parse failures
          }
        }
      }
    };

    const buildProgressSnapshot = () => {
      const totalChecked = baseKeysChecked + getSessionKeysChecked();
      const checkedBig = BigInt(totalChecked);
      if (isRandomLike) {
        return {
          totalChecked,
          progressFraction: visitedBucketsCount / KEYSPACE_MAP_BUCKETS,
          progressPercentLabel: formatExactProgressPercent(checkedBig, request.totalKeys),
        };
      }
      return {
        totalChecked,
        progressFraction: computeBigIntProgressFraction(checkedBig, request.totalKeys),
        progressPercentLabel: formatExactProgressPercent(checkedBig, request.totalKeys),
      };
    };

    const createCheckpointSnapshot = (): ScanCheckpoint => {
      const sessionElapsed = Math.max(0, Math.round(performance.now() - startTime));
      const cpWorkers = workerCheckpoints.map((wc) => ({ ...wc }));
      if (useDynamicLinear && sharedLinearHead <= sharedLinearTail) {
        cpWorkers.push({
          workerIndex: cpWorkers.length,
          sliceStartHex: sharedLinearHead.toString(16),
          sliceEndHex: sharedLinearTail.toString(16),
          nextCursorHex: sharedLinearHead.toString(16),
          keysChecked: 0,
        });
      }
      return {
        id: checkpointId,
        savedAtMillis: Date.now(),
        startedAtMillis,
        label: request.label,
        targetAddress: request.targetAddress,
        startHex: request.startHexNormalized,
        endHex: request.endHexNormalized,
        mode: request.mode,
        strategy: request.strategy,
        workerCount: slices.length,
        source: request.source,
        keysChecked: baseKeysChecked + getSessionKeysChecked(),
        elapsedMillis: baseElapsedMillis + sessionElapsed,
        visitedBuckets: [...visitedBuckets],
        visitedBucketsCount,
        permutationSeedHex,
        workerCheckpoints: cpWorkers,
      };
    };

    this.snapshotBuilder = createCheckpointSnapshot;

    if (slices.length === 0) {
      this.cleanup();
      const snap = buildProgressSnapshot();
      callbacks.onStateChange((prev) => ({
        ...prev,
        status: 'COMPLETED_NO_MATCH',
        activeLabel: request.label,
        targetAddress: request.targetAddress,
        startHex: request.startHexNormalized,
        endHex: request.endHexNormalized,
        mode: request.mode,
        strategy: request.strategy,
        workerCount: request.workerCount,
        keysChecked: snap.totalChecked,
        totalKeysDisplay,
        progressFraction: 1,
        progressPercentLabel: '100.00%',
        keysPerSecond: 0,
        elapsedMillis: baseElapsedMillis,
        statusMessage: 'Range complete · no match found',
        matchResult: null,
        workerLocations: [],
        visitedBuckets: [...visitedBuckets],
        visitedBucketsCount,
        recentRandomJumps: [],
      }));
      callbacks.onCompleteRecord({
        id: `${wallStart}-${Math.random().toString(36).slice(2, 8)}`,
        timestampMillis: wallStart,
        label: request.label,
        targetAddress: request.targetAddress,
        startHex: request.startHexNormalized,
        endHex: request.endHexNormalized,
        modeName: profile.displayName,
        strategyName: strategyLabel,
        workerCount: request.workerCount,
        keysChecked: snap.totalChecked,
        durationMillis: baseElapsedMillis,
        outcome: 'COMPLETED_NO_MATCH',
        source: request.source,
        note: 'Resumed slice already complete',
      });
      return;
    }

    try {
      const navWithWakeLock = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
      };
      if (navWithWakeLock.wakeLock) {
        void navWithWakeLock.wakeLock
          .request('screen')
          .then((sentinel) => {
            if (this.active) {
              this.wakeLock = sentinel;
            } else {
              void sentinel.release().catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch {
      // WakeLock not supported
    }

    void subscribeNativeStopRequested(() => {
      this.stop();
    }).then((unsub) => {
      if (this.active) {
        this.unsubNativeStop = unsub;
      } else {
        unsub();
      }
    });

    const initialSnap = buildProgressSnapshot();
    const wasmTierLabel = isWasmSimdSupported() ? 'WASM SIMD (v128)' : 'WASM';
    const initialTierLabel = cachedHardwareProfile?.nativeAvailable
      ? cachedHardwareProfile.engineTier
      : `${profile.displayName} · ${wasmTierLabel}`;

    callbacks.onStateChange((prev) => ({
      ...prev,
      status: 'RUNNING',
      activeLabel: request.label,
      targetAddress: request.targetAddress,
      startHex: request.startHexNormalized,
      endHex: request.endHexNormalized,
      mode: request.mode,
      strategy: request.strategy,
      workerCount: slices.length,
      keysChecked: initialSnap.totalChecked,
      totalKeysDisplay,
      progressFraction: initialSnap.progressFraction,
      progressPercentLabel: initialSnap.progressPercentLabel,
      keysPerSecond: 0,
      elapsedMillis: baseElapsedMillis,
      statusMessage: resumeFrom
        ? `Resumed ${strategyLabel} (${initialSnap.totalChecked.toLocaleString()} keys) · ${slices.length} thread(s)`
        : `Running ${strategyLabel} on ${slices.length} thread(s) · ${initialTierLabel}`,
      matchResult: null,
      workerLocations: workerLocations.map((w) => ({ ...w })),
      visitedBuckets: [...visitedBuckets],
      visitedBucketsCount,
      recentRandomJumps: [],
    }));

    const finalize = (
      outcome: ScanSessionState['status'],
      statusMessage: string,
      note: string,
      matchedHex?: string
    ) => {
      if (settled) return;
      settled = true;

      const finalCheckpoint = outcome === 'STOPPED' ? createCheckpointSnapshot() : null;
      const sessKeys = getSessionKeysChecked();

      this.cleanup();

      const sessionElapsed = Math.max(1, Math.round(performance.now() - startTime));
      const totalElapsed = baseElapsedMillis + sessionElapsed;
      const rate = (sessKeys * 1000) / sessionElapsed;

      let matchResult: ScanSessionState['matchResult'] = null;
      if (outcome === 'MATCH_FOUND' && matchedHex) {
        const scalar = BigInt(`0x${matchedHex}`);
        const wifCompressed = deriveCompressedWif(scalar);
        matchResult = {
          address: request.targetAddress,
          privateKeyHex: matchedHex,
          wifCompressed,
        };
      }

      const snap = buildProgressSnapshot();
      const finalFraction =
        outcome === 'MATCH_FOUND' && !isRandomLike
          ? 1
          : outcome === 'COMPLETED_NO_MATCH'
            ? 1
            : snap.progressFraction;

      callbacks.onStateChange((prev) => ({
        ...prev,
        status: outcome,
        keysChecked: snap.totalChecked,
        progressFraction: finalFraction,
        progressPercentLabel:
          outcome === 'COMPLETED_NO_MATCH' ? '100.00%' : snap.progressPercentLabel,
        keysPerSecond: rate,
        elapsedMillis: totalElapsed,
        lastSavedMillis: finalCheckpoint ? finalCheckpoint.savedAtMillis : prev.lastSavedMillis,
        statusMessage,
        matchResult,
        workerLocations: workerLocations.map((w) => ({ ...w })),
        visitedBuckets: [...visitedBuckets],
        visitedBucketsCount,
        recentRandomJumps: [...recentRandomJumps],
      }));

      if (finalCheckpoint && callbacks.onStoppedCheckpoint) {
        callbacks.onStoppedCheckpoint(finalCheckpoint);
      }

      if (outcome === 'MATCH_FOUND' && matchResult) {
        void notifyNativeMatchFound({
          label: request.label,
          address: request.targetAddress,
          foundCount: (callbacks.getFoundCount?.() ?? 0) + 1,
        });
      }

      callbacks.onCompleteRecord({
        id: `${wallStart}-${Math.random().toString(36).slice(2, 8)}`,
        timestampMillis: wallStart,
        label: request.label,
        targetAddress: request.targetAddress,
        startHex: request.startHexNormalized,
        endHex: request.endHexNormalized,
        modeName: cachedHardwareProfile?.nativeAvailable
          ? `${profile.displayName} · Native C++`
          : profile.displayName,
        strategyName: strategyLabel,
        workerCount: slices.length,
        keysChecked: snap.totalChecked,
        durationMillis: totalElapsed,
        outcome,
        source: request.source,
        note,
        foundPrivateKeyHex: matchResult?.privateKeyHex,
        foundWifCompressed: matchResult?.wifCompressed,
      });
    };

    const launchWebGpuCoProcessor = () => {
      if (!request.useWebGpu) return;
      void (async () => {
        if (isZeroOverlap && permutationSeedHex) {
          const blockSize = choosePermutationBlockSize(request.totalKeys);
          const totalBlocks = computeTotalBlocks(request.totalKeys, blockSize);
          if (totalBlocks <= BigInt(slices.length * 4)) {
            return;
          }
          const seed = BigInt(`0x${permutationSeedHex}`);
          let tailIdx = totalBlocks - 1n;
          let currentBounds = getPermutedBlockBounds(
            request.startKey,
            request.endKey,
            blockSize,
            totalBlocks,
            tailIdx,
            seed
          );
          const gpuSession = await createWebGpuSession(currentBounds.blockStart, request.targetHash160);
          if (!gpuSession || settled || this.gpuAbortFlag) {
            gpuSession?.destroy();
            return;
          }
          try {
            let cursorKey = currentBounds.blockStart;
            const batchSpan = BigInt(gpuSession.batchSpan);
            while (
              !settled &&
              !this.gpuAbortFlag &&
              !this.isStopping &&
              tailIdx > BigInt(slices.length * 2)
            ) {
              if (cursorKey + batchSpan - 1n > currentBounds.blockEnd) {
                tailIdx -= 1n;
                currentBounds = getPermutedBlockBounds(
                  request.startKey,
                  request.endKey,
                  blockSize,
                  totalBlocks,
                  tailIdx,
                  seed
                );
                cursorKey = currentBounds.blockStart;
                // Reuse existing GPU pipeline & buffers with zero shader recompilation!
                gpuSession.resetStartKey(cursorKey);
              }
              const res = await gpuSession.dispatchBatch(cursorKey);
              if (settled || this.gpuAbortFlag) break;
              gpuSessionKeysChecked += res.checked;
              markBucketSpan(cursorKey, cursorKey + BigInt(res.checked - 1));
              if (res.matchedKey !== null) {
                finalize(
                  'MATCH_FOUND',
                  `Match found (WebGPU · ${strategyLabel}) — saved to History Vault`,
                  'WebGPU batch verification match found',
                  res.matchedKey.toString(16).padStart(64, '0')
                );
                break;
              }
              cursorKey += batchSpan;
            }
          } finally {
            gpuSession.destroy();
          }
          return;
        }

        if (useDynamicLinear && request.totalKeys >= 262_144n) {
          // Steal contiguous multi-batch chunks from sharedLinearTail downward so GPU & CPU never overlap
          const gpuSession = await createWebGpuSession(request.startKey, request.targetHash160);
          if (!gpuSession || settled || this.gpuAbortFlag) {
            gpuSession?.destroy();
            return;
          }
          try {
            const batchSpan = BigInt(gpuSession.batchSpan);
            const superChunk = batchSpan * 4n;
            while (!settled && !this.gpuAbortFlag && !this.isStopping) {
              const avail = sharedLinearTail - sharedLinearHead + 1n;
              if (avail < superChunk) break;
              const chunkStart = sharedLinearTail - superChunk + 1n;
              sharedLinearTail = chunkStart - 1n;
              gpuSession.resetStartKey(chunkStart);
              let cursorKey = chunkStart;
              for (let b = 0; b < 4; b++) {
                if (settled || this.gpuAbortFlag || this.isStopping) break;
                const res = await gpuSession.dispatchBatch(cursorKey);
                if (settled || this.gpuAbortFlag) break;
                gpuSessionKeysChecked += res.checked;
                markBucketSpan(cursorKey, cursorKey + BigInt(res.checked - 1));
                if (res.matchedKey !== null) {
                  finalize(
                    'MATCH_FOUND',
                    `Match found (WebGPU · ${strategyLabel}) — saved to History Vault`,
                    'WebGPU dynamic tail verification match found',
                    res.matchedKey.toString(16).padStart(64, '0')
                  );
                  return;
                }
                cursorKey += batchSpan;
              }
            }
          } finally {
            gpuSession.destroy();
          }
        }
      })();
    };

    const launchWebWorkersFallback = () => {
      const initialSnapNotif = buildProgressSnapshot();
      void startNativeForegroundScan({
        label: request.label,
        workerCount: slices.length,
        keysPerSecond: 0,
        keysChecked: initialSnapNotif.totalChecked,
        progressLabel: isRandomLike
          ? `${visitedBucketsCount}/100 zones`
          : initialSnapNotif.progressPercentLabel,
        elapsedText: formatElapsedForNotification(baseElapsedMillis),
        foundCount: callbacks.getFoundCount?.() ?? 0,
      });

      let lastNativeNotifMillis = performance.now();
      this.monitorTimer = window.setInterval(() => {
        if (settled) return;
        const now = performance.now();
        const sessionElapsed = Math.max(1, Math.round(now - startTime));
        const totalElapsed = baseElapsedMillis + sessionElapsed;
        const rate = (getSessionKeysChecked() * 1000) / sessionElapsed;
        const snap = buildProgressSnapshot();
        callbacks.onStateChange((prev) => ({
          ...prev,
          keysChecked: snap.totalChecked,
          progressFraction: snap.progressFraction,
          progressPercentLabel: snap.progressPercentLabel,
          keysPerSecond: rate,
          elapsedMillis: totalElapsed,
          statusMessage: isRandomLike
            ? `${strategyLabel} · ${visitedBucketsCount}/${KEYSPACE_MAP_BUCKETS} zones · ${formatThroughput(rate)}`
            : `Linear · ${snap.progressPercentLabel} · ${formatThroughput(rate)}`,
          workerLocations: workerLocations.map((w) => ({ ...w })),
          visitedBuckets: [...visitedBuckets],
          visitedBucketsCount,
          recentRandomJumps: [...recentRandomJumps],
        }));

        if (now - lastNativeNotifMillis >= 1000) {
          lastNativeNotifMillis = now;
          void updateNativeForegroundNotification({
            label: request.label,
            workerCount: slices.length,
            keysPerSecond: Math.round(rate),
            keysChecked: snap.totalChecked,
            progressLabel: isRandomLike
              ? `${visitedBucketsCount}/100 zones (${snap.progressPercentLabel})`
              : snap.progressPercentLabel,
            elapsedText: formatElapsedForNotification(totalElapsed),
            foundCount: callbacks.getFoundCount?.() ?? 0,
          });
        }
      }, 250);

      launchWebGpuCoProcessor();

      for (const slice of slices) {
        const worker = new Worker(new URL('../workers/scanWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.workers.push(worker);

        worker.onmessage = (event: MessageEvent<WorkerOutgoingMessage>) => {
          if (settled) return;
          const msg = event.data;

          if (msg.type === 'PROGRESS') {
            workerSessionKeysChecked += msg.deltaChecked;
            const loc = workerLocations[msg.workerIndex];
            const wc = workerCheckpoints[msg.workerIndex];
            const curKey = BigInt(`0x${msg.currentHex}`);

            if (loc) {
              const ancKey = BigInt(`0x${msg.anchorHex}`);
              const posRatio = computeNormalizedPosition(curKey, request.startKey, request.endKey);
              loc.currentHex = msg.currentHex;
              loc.anchorHex = msg.anchorHex;
              loc.positionRatio = posRatio;
              loc.keysChecked += msg.deltaChecked;

              markBucketSpan(ancKey, curKey);

              if (isRandomLike && msg.isNewAnchor) {
                const ancRatio = computeNormalizedPosition(
                  ancKey,
                  request.startKey,
                  request.endKey
                );
                recentRandomJumps.unshift({
                  id: `${wallStart}-${jumpSeq++}`,
                  workerIndex: msg.workerIndex,
                  anchorHex: msg.anchorHex,
                  positionRatio: ancRatio,
                  timestampMillis: Date.now(),
                });
                if (recentRandomJumps.length > 8) {
                  recentRandomJumps.pop();
                }
              }
            }

            if (wc) {
              wc.nextCursorHex =
                isZeroOverlap && msg.completedLogicalBlockHex
                  ? msg.completedLogicalBlockHex
                  : (curKey + 1n).toString(16);
              wc.keysChecked += msg.deltaChecked;
            }
            return;
          }

          if (msg.type === 'REQUEST_WORK') {
            workerSessionKeysChecked += msg.deltaChecked;
            const loc = workerLocations[msg.workerIndex];
            const wc = workerCheckpoints[msg.workerIndex];
            if (loc) {
              loc.keysChecked += msg.deltaChecked;
            }
            if (wc) {
              wc.keysChecked += msg.deltaChecked;
            }

            if (
              !this.isStopping &&
              useDynamicLinear &&
              sharedLinearHead <= sharedLinearTail
            ) {
              const nextStart = sharedLinearHead;
              const rawEnd = nextStart + dynamicChunkSize - 1n;
              const nextEnd = rawEnd > sharedLinearTail ? sharedLinearTail : rawEnd;
              sharedLinearHead = nextEnd + 1n;

              if (loc) {
                loc.anchorHex = nextStart.toString(16);
                loc.currentHex = nextStart.toString(16);
                loc.positionRatio = computeNormalizedPosition(nextStart, request.startKey, request.endKey);
                loc.sliceStartRatio = computeNormalizedPosition(nextStart, request.startKey, request.endKey);
                loc.sliceEndRatio = computeNormalizedPosition(nextEnd, request.startKey, request.endKey);
              }
              if (wc) {
                wc.sliceStartHex = nextStart.toString(16);
                wc.sliceEndHex = nextEnd.toString(16);
                wc.nextCursorHex = nextStart.toString(16);
              }
              const reply: WorkerIncomingMessage = {
                type: 'WORK_CHUNK',
                startHex: nextStart.toString(16),
                endHex: nextEnd.toString(16),
              };
              worker.postMessage(reply);
            } else {
              const reply: WorkerIncomingMessage = { type: 'NO_MORE_WORK' };
              worker.postMessage(reply);
            }
            return;
          }

          if (msg.type === 'MATCH') {
            workerSessionKeysChecked += msg.deltaChecked;
            const loc = workerLocations[msg.workerIndex];
            if (loc) {
              const curKey = BigInt(`0x${msg.currentHex}`);
              loc.currentHex = msg.currentHex;
              loc.positionRatio = computeNormalizedPosition(
                curKey,
                request.startKey,
                request.endKey
              );
              loc.keysChecked += msg.deltaChecked;
              markBucketSpan(curKey, curKey);
            }
            const totalChecked = baseKeysChecked + getSessionKeysChecked();
            finalize(
              'MATCH_FOUND',
              `Match found (${strategyLabel}) — saved to History Vault`,
              `${strategyLabel} verification match found after ${totalChecked.toLocaleString()} keys`,
              msg.privateKeyHex
            );
            return;
          }

          if (msg.type === 'DONE') {
            workerSessionKeysChecked += msg.deltaChecked;
            const loc = workerLocations[msg.workerIndex];
            const wc = workerCheckpoints[msg.workerIndex];
            const curKey = BigInt(`0x${msg.currentHex}`);

            if (loc) {
              loc.currentHex = msg.currentHex;
              loc.positionRatio = computeNormalizedPosition(
                curKey,
                request.startKey,
                request.endKey
              );
              loc.keysChecked += msg.deltaChecked;
              const spanStart = wc ? BigInt(`0x${wc.sliceStartHex}`) : slice.startKey;
              markBucketSpan(spanStart <= curKey ? spanStart : curKey, curKey);
            }
            if (wc) {
              if (isZeroOverlap && msg.completedLogicalBlockHex) {
                wc.nextCursorHex = msg.completedLogicalBlockHex;
              } else {
                const wcEnd = BigInt(`0x${wc.sliceEndHex}`);
                const nextCursor =
                  !isRandomLike && !this.isStopping ? wcEnd + 1n : curKey + 1n;
                wc.nextCursorHex = nextCursor.toString(16);
              }
              wc.keysChecked += msg.deltaChecked;
            }

            completedWorkers++;
            if (completedWorkers >= slices.length) {
              const totalChecked = baseKeysChecked + getSessionKeysChecked();
              if (this.isStopping) {
                finalize(
                  'STOPPED',
                  `Scan stopped · ${totalChecked.toLocaleString()} keys checked (saved)`,
                  `Stopped by user (${strategyLabel})`
                );
              } else {
                finalize(
                  'COMPLETED_NO_MATCH',
                  'Range complete · no match found',
                  'Range exhausted with no match'
                );
              }
            }
            return;
          }

          if (msg.type === 'ERROR') {
            finalize('ERROR', `Error: ${msg.message}`, msg.message);
          }
        };

        worker.onerror = (err) => {
          if (!settled) {
            finalize(
              'ERROR',
              `Worker error: ${err.message || 'Execution failed'}`,
              err.message || 'Worker execution failed'
            );
          }
        };

        worker.postMessage({
          type: 'START',
          workerIndex: slice.workerIndex,
          startHex: slice.startKey.toString(16),
          endHex: slice.endKey.toString(16),
          targetHash160: request.targetHash160,
          strategy: request.strategy,
          yieldEveryBatches: profile.yieldEveryBatches,
          yieldMillis: profile.yieldMillis,
          dynamicLinear: useDynamicLinear,
          logicalBlockStartHex:
            slice.logicalBlockStart !== undefined ? slice.logicalBlockStart.toString(16) : undefined,
          logicalBlockStepHex:
            slice.logicalBlockStep !== undefined ? slice.logicalBlockStep.toString(16) : undefined,
          permutationSeedHex,
        });
      }
    };

    const tryNativeAndroidEngine = async () => {
      const hw = cachedHardwareProfile ?? (await getDeviceHardwareProfile());
      if (hw) cachedHardwareProfile = hw;
      if (settled || !this.active || this.isStopping) return;

      if (!hw?.nativeAvailable) {
        launchWebWorkersFallback();
        return;
      }

      const [unsubMatch, unsubComplete] = await Promise.all([
        subscribeNativeMatch((ev) => {
          if (settled) return;
          if (ev.snapshotJson) {
            try {
              mergeNativeSnapshot(JSON.parse(ev.snapshotJson) as NativeScanSnapshot);
            } catch {
              // Ignore parse error
            }
          }
          nativeSessionKeysChecked = Math.max(
            nativeSessionKeysChecked,
            Math.max(0, ev.totalKeysChecked - baseKeysChecked)
          );
          finalize(
            'MATCH_FOUND',
            `Match found (${hw.engineTier}) — saved to History Vault`,
            `${hw.engineTier} match found after ${ev.totalKeysChecked.toLocaleString()} keys`,
            ev.matchedHex
          );
        }),
        subscribeNativeComplete((ev) => {
          if (settled) return;
          if (ev.snapshotJson) {
            try {
              mergeNativeSnapshot(JSON.parse(ev.snapshotJson) as NativeScanSnapshot);
            } catch {
              // Ignore parse error
            }
          }
          nativeSessionKeysChecked = Math.max(
            nativeSessionKeysChecked,
            Math.max(0, ev.totalKeysChecked - baseKeysChecked)
          );
          if (ev.stopped || this.isStopping) {
            finalize(
              'STOPPED',
              `Scan stopped · ${ev.totalKeysChecked.toLocaleString()} keys checked (saved)`,
              `Stopped by user (${hw.engineTier})`
            );
          } else {
            finalize(
              'COMPLETED_NO_MATCH',
              'Range complete · no match found',
              `Range exhausted with no match (${hw.engineTier})`
            );
          }
        }),
      ]);

      if (settled || !this.active || this.isStopping) {
        unsubMatch();
        unsubComplete();
        return;
      }

      this.unsubNativeMatch = unsubMatch;
      this.unsubNativeComplete = unsubComplete;
      this.nativeEngineActive = true;

      const startRes = await startNativeScanEngine({
        label: request.label,
        targetAddress: request.targetAddress,
        rangeStartHex: request.startHexNormalized,
        rangeEndHex: request.endHexNormalized,
        targetHash160Hex: bytesToHex(request.targetHash160),
        strategy: isZeroOverlap ? 1 : isRandom ? 2 : 0,
        threadCount: slices.length,
        batchSize: hw.recommendedBatchSize || 2048,
        modeName: profile.displayName,
        permutationSeedHex: permutationSeedHex || '',
        baseKeysChecked,
        baseElapsedMillis,
        foundCount: callbacks.getFoundCount?.() ?? 0,
        slices: slices.map((s) => ({
          workerIndex: s.workerIndex,
          startHex: s.startKey.toString(16),
          endHex: s.endKey.toString(16),
          cursorHex:
            isZeroOverlap && s.logicalBlockStart !== undefined
              ? s.logicalBlockStart.toString(16)
              : s.startKey.toString(16),
          keysCheckedBase: workerCheckpoints[s.workerIndex]?.keysChecked ?? 0,
        })),
      });

      if (!startRes.started) {
        this.nativeEngineActive = false;
        unsubMatch();
        unsubComplete();
        this.unsubNativeMatch = null;
        this.unsubNativeComplete = null;
        if (!settled && this.active && !this.isStopping) {
          launchWebWorkersFallback();
        }
        return;
      }

      // Optionally pair WebGPU compute on tail blocks if available & enabled
      launchWebGpuCoProcessor();

      // Poll native C++ snapshot at 4Hz for crisp live UI telemetry
      this.monitorTimer = window.setInterval(() => {
        if (settled || !this.active) return;
        void getNativeScanSnapshot().then((nativeSnap) => {
          if (!nativeSnap || settled) return;
          mergeNativeSnapshot(nativeSnap);

          if (nativeSnap.matchFound && nativeSnap.matchedHex) {
            finalize(
              'MATCH_FOUND',
              `Match found (${hw.engineTier}) — saved to History Vault`,
              `${hw.engineTier} match found after ${nativeSnap.totalKeysChecked.toLocaleString()} keys`,
              nativeSnap.matchedHex
            );
            return;
          }

          const sessionElapsed = Math.max(1, Math.round(performance.now() - startTime));
          const totalElapsed = baseElapsedMillis + sessionElapsed;
          const rate = (getSessionKeysChecked() * 1000) / sessionElapsed;
          const prog = buildProgressSnapshot();

          callbacks.onStateChange((prev) => ({
            ...prev,
            keysChecked: prog.totalChecked,
            progressFraction: prog.progressFraction,
            progressPercentLabel: prog.progressPercentLabel,
            keysPerSecond: rate,
            elapsedMillis: totalElapsed,
            statusMessage: isRandomLike
              ? `${hw.engineTier} · ${visitedBucketsCount}/${KEYSPACE_MAP_BUCKETS} zones · ${formatThroughput(rate)}`
              : `${hw.engineTier} · ${prog.progressPercentLabel} · ${formatThroughput(rate)}`,
            workerLocations: workerLocations.map((w) => ({ ...w })),
            visitedBuckets: [...visitedBuckets],
            visitedBucketsCount,
          }));
        });
      }, 250);
    };

    if (isNativeAndroid()) {
      void tryNativeAndroidEngine();
    } else {
      launchWebWorkersFallback();
    }
  }

  stop(): void {
    if (!this.active) return;
    this.isStopping = true;
    this.gpuAbortFlag = true;
    if (this.nativeEngineActive) {
      void stopNativeScanEngine();
    }
    for (const worker of this.workers) {
      worker.postMessage({ type: 'STOP' });
    }
  }

  private cleanup(): void {
    this.active = false;
    this.nativeEngineActive = false;
    this.gpuAbortFlag = true;
    this.snapshotBuilder = null;
    if (this.unsubNativeStop) {
      this.unsubNativeStop();
      this.unsubNativeStop = null;
    }
    if (this.unsubNativeMatch) {
      this.unsubNativeMatch();
      this.unsubNativeMatch = null;
    }
    if (this.unsubNativeComplete) {
      this.unsubNativeComplete();
      this.unsubNativeComplete = null;
    }
    void stopNativeForegroundScan();
    if (this.monitorTimer !== null) {
      window.clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
  }
}
