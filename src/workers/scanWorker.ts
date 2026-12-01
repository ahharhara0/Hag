import { randomScalarInRange, targetHash160ToWords } from '../crypto/fastBatchEngine';
import {
  choosePermutationBlockSize,
  computeTotalBlocks,
  getPermutedBlockBounds,
} from '../crypto/feistelPermutation';
import {
  WASM_BATCH_KEYS,
  createWasmSecpInstance,
  type WasmSecpInstance,
} from '../crypto/wasmSecpKernel';
import type { SearchStrategy } from '../domain/models';

export interface WorkerStartMessage {
  type: 'START';
  workerIndex: number;
  startHex: string;
  endHex: string;
  targetHash160: Uint8Array;
  strategy: SearchStrategy;
  yieldEveryBatches: number;
  yieldMillis: number;
  dynamicLinear?: boolean;
  logicalBlockStartHex?: string;
  logicalBlockStepHex?: string;
  permutationSeedHex?: string;
}

export interface WorkerStopMessage {
  type: 'STOP';
}

export interface WorkerWorkChunkMessage {
  type: 'WORK_CHUNK';
  startHex: string;
  endHex: string;
}

export interface WorkerNoMoreWorkMessage {
  type: 'NO_MORE_WORK';
}

export type WorkerIncomingMessage =
  | WorkerStartMessage
  | WorkerStopMessage
  | WorkerWorkChunkMessage
  | WorkerNoMoreWorkMessage;

export type WorkerOutgoingMessage =
  | {
      type: 'PROGRESS';
      workerIndex: number;
      deltaChecked: number;
      currentHex: string;
      anchorHex: string;
      isNewAnchor: boolean;
      completedLogicalBlockHex?: string;
    }
  | {
      type: 'REQUEST_WORK';
      workerIndex: number;
      deltaChecked: number;
      currentHex: string;
    }
  | {
      type: 'MATCH';
      workerIndex: number;
      privateKeyHex: string;
      deltaChecked: number;
      currentHex: string;
    }
  | {
      type: 'DONE';
      workerIndex: number;
      deltaChecked: number;
      currentHex: string;
      completedLogicalBlockHex?: string;
    }
  | { type: 'ERROR'; workerIndex: number; message: string };

const REPORT_BATCH_THRESHOLD = 131072;
const LARGE_RANDOM_BURST = 65536;
const SMALL_RANDOM_BURST = 64;

let cachedWasm: WasmSecpInstance | null = null;
let stopRequested = false;
let pendingWorkResolve: ((msg: WorkerWorkChunkMessage | WorkerNoMoreWorkMessage) => void) | null = null;

function getWorkerWasm(): WasmSecpInstance {
  if (!cachedWasm) {
    cachedWasm = createWasmSecpInstance();
  }
  return cachedWasm;
}

const yieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;

function yieldZeroClamp(): Promise<void> {
  if (!yieldChannel) {
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return new Promise<void>((resolve) => {
    yieldChannel.port1.onmessage = () => resolve();
    yieldChannel.port2.postMessage(null);
  });
}

async function cooperativeYield(yieldMillis: number): Promise<void> {
  if (yieldMillis <= 0) {
    await yieldZeroClamp();
  } else {
    await new Promise<void>((resolve) => setTimeout(resolve, yieldMillis));
  }
}

self.onmessage = (event: MessageEvent<WorkerIncomingMessage>) => {
  const msg = event.data;
  if (msg.type === 'STOP') {
    stopRequested = true;
    if (pendingWorkResolve) {
      const resolve = pendingWorkResolve;
      pendingWorkResolve = null;
      resolve({ type: 'NO_MORE_WORK' });
    }
    return;
  }
  if (msg.type === 'WORK_CHUNK' || msg.type === 'NO_MORE_WORK') {
    if (pendingWorkResolve) {
      const resolve = pendingWorkResolve;
      pendingWorkResolve = null;
      resolve(msg);
    }
    return;
  }
  if (msg.type === 'START') {
    stopRequested = false;
    pendingWorkResolve = null;
    void runSlice(msg);
  }
};

function requestNextWorkChunk(
  workerIndex: number,
  deltaChecked: number,
  currentHex: string
): Promise<WorkerWorkChunkMessage | WorkerNoMoreWorkMessage> {
  if (stopRequested) {
    return Promise.resolve({ type: 'NO_MORE_WORK' });
  }
  return new Promise((resolve) => {
    pendingWorkResolve = resolve;
    const reqMsg: WorkerOutgoingMessage = {
      type: 'REQUEST_WORK',
      workerIndex,
      deltaChecked,
      currentHex,
    };
    self.postMessage(reqMsg);
  });
}

async function runSlice(msg: WorkerStartMessage): Promise<void> {
  try {
    const startKey = BigInt(`0x${msg.startHex}`);
    const endKey = BigInt(`0x${msg.endHex}`);
    const targetWords = targetHash160ToWords(msg.targetHash160);

    const wasm = getWorkerWasm();
    wasm.setTargetWords(
      targetWords[0],
      targetWords[1],
      targetWords[2],
      targetWords[3],
      targetWords[4]
    );

    // 64 symmetric batches (~65.6k keys) per JS<->WASM burst on Turbo/Ultra; 4 batches (~4.1k) on Low Power
    const burstBatches =
      msg.yieldEveryBatches === 1
        ? 4
        : msg.yieldEveryBatches > 1 && msg.yieldEveryBatches < 64
          ? 16
          : 64;

    let pendingProgress = 0;
    let totalBursts = 0;
    let lastYieldTime = performance.now();
    let lastKey = startKey;
    let completedLogicalBlockHex: string | undefined = msg.logicalBlockStartHex;

    const maybeYield = async (): Promise<void> => {
      if (msg.yieldMillis > 0 && msg.yieldEveryBatches > 0 && totalBursts % msg.yieldEveryBatches === 0) {
        await cooperativeYield(msg.yieldMillis);
        lastYieldTime = performance.now();
        return;
      }
      const now = performance.now();
      if (now - lastYieldTime >= 80 || msg.yieldEveryBatches === 1) {
        await cooperativeYield(msg.yieldEveryBatches === 1 ? msg.yieldMillis : 0);
        lastYieldTime = performance.now();
      }
    };

    const scanWindow = async (
      windowStart: bigint,
      windowEnd: bigint,
      announceAnchor: boolean
    ): Promise<bigint | null> => {
      const anchorHex = windowStart.toString(16);
      let isFirstReportForAnchor = announceAnchor;

      const matched = await wasm.scanWindowAsync(
        windowStart,
        windowEnd,
        () => stopRequested,
        burstBatches,
        async (delta, currentKey) => {
          lastKey = currentKey;
          pendingProgress += delta;
          totalBursts++;

          const now = performance.now();
          if (
            pendingProgress >= REPORT_BATCH_THRESHOLD ||
            isFirstReportForAnchor ||
            now - lastYieldTime >= 150
          ) {
            const progressMsg: WorkerOutgoingMessage = {
              type: 'PROGRESS',
              workerIndex: msg.workerIndex,
              deltaChecked: pendingProgress,
              currentHex: currentKey.toString(16),
              anchorHex,
              isNewAnchor: isFirstReportForAnchor,
              completedLogicalBlockHex,
            };
            self.postMessage(progressMsg);
            pendingProgress = 0;
            isFirstReportForAnchor = false;
            await cooperativeYield(msg.yieldMillis);
            lastYieldTime = performance.now();
          } else if (msg.yieldEveryBatches === 1 || now - lastYieldTime >= 80) {
            await maybeYield();
          }
        }
      );

      return matched;
    };

    if (msg.strategy === 'ZERO_OVERLAP') {
      const totalKeys = endKey - startKey + 1n;
      const blockSize = choosePermutationBlockSize(totalKeys);
      const totalBlocks = computeTotalBlocks(totalKeys, blockSize);
      const seed = BigInt(`0x${msg.permutationSeedHex || '0123456789abcdef'}`);
      let logicalIdx = msg.logicalBlockStartHex
        ? BigInt(`0x${msg.logicalBlockStartHex}`)
        : BigInt(msg.workerIndex);
      const step = msg.logicalBlockStepHex ? BigInt(`0x${msg.logicalBlockStepHex}`) : 1n;
      completedLogicalBlockHex = logicalIdx.toString(16);

      while (!stopRequested && logicalIdx < totalBlocks) {
        const bounds = getPermutedBlockBounds(
          startKey,
          endKey,
          blockSize,
          totalBlocks,
          logicalIdx,
          seed
        );
        const match = await scanWindow(bounds.blockStart, bounds.blockEnd, true);
        if (match !== null) {
          const out: WorkerOutgoingMessage = {
            type: 'MATCH',
            workerIndex: msg.workerIndex,
            privateKeyHex: match.toString(16).padStart(64, '0'),
            deltaChecked: pendingProgress,
            currentHex: match.toString(16),
          };
          self.postMessage(out);
          return;
        }
        if (!stopRequested) {
          logicalIdx += step;
          completedLogicalBlockHex = logicalIdx.toString(16);
        }
      }
    } else if (msg.strategy === 'RANDOM') {
      const span = endKey - startKey + 1n;
      const burstSize =
        span <= 256n
          ? 1n
          : span <= 8192n
            ? BigInt(SMALL_RANDOM_BURST)
            : BigInt(Math.max(LARGE_RANDOM_BURST, WASM_BATCH_KEYS * 64));

      while (!stopRequested) {
        const anchor = randomScalarInRange(startKey, endKey);
        const burstEnd = anchor + burstSize - 1n;
        const clampedEnd = burstEnd > endKey ? endKey : burstEnd;
        const match = await scanWindow(anchor, clampedEnd, true);
        if (match !== null) {
          const out: WorkerOutgoingMessage = {
            type: 'MATCH',
            workerIndex: msg.workerIndex,
            privateKeyHex: match.toString(16).padStart(64, '0'),
            deltaChecked: pendingProgress,
            currentHex: match.toString(16),
          };
          self.postMessage(out);
          return;
        }
      }
    } else if (msg.dynamicLinear) {
      let chunkStart = startKey;
      let chunkEnd = endKey;
      while (!stopRequested) {
        const match = await scanWindow(chunkStart, chunkEnd, false);
        if (match !== null) {
          const out: WorkerOutgoingMessage = {
            type: 'MATCH',
            workerIndex: msg.workerIndex,
            privateKeyHex: match.toString(16).padStart(64, '0'),
            deltaChecked: pendingProgress,
            currentHex: match.toString(16),
          };
          self.postMessage(out);
          return;
        }
        if (stopRequested) break;

        const flushed = pendingProgress;
        pendingProgress = 0;
        const next = await requestNextWorkChunk(
          msg.workerIndex,
          flushed,
          lastKey.toString(16)
        );
        if (next.type === 'NO_MORE_WORK') break;
        chunkStart = BigInt(`0x${next.startHex}`);
        chunkEnd = BigInt(`0x${next.endHex}`);
      }
    } else {
      const match = await scanWindow(startKey, endKey, false);
      if (match !== null) {
        const out: WorkerOutgoingMessage = {
          type: 'MATCH',
          workerIndex: msg.workerIndex,
          privateKeyHex: match.toString(16).padStart(64, '0'),
          deltaChecked: pendingProgress,
          currentHex: match.toString(16),
        };
        self.postMessage(out);
        return;
      }
    }

    const doneMsg: WorkerOutgoingMessage = {
      type: 'DONE',
      workerIndex: msg.workerIndex,
      deltaChecked: pendingProgress,
      currentHex: lastKey.toString(16),
      completedLogicalBlockHex,
    };
    self.postMessage(doneMsg);
  } catch (err) {
    const errMsg: WorkerOutgoingMessage = {
      type: 'ERROR',
      workerIndex: msg.workerIndex,
      message: err instanceof Error ? err.message : 'Worker execution failure',
    };
    self.postMessage(errMsg);
  }
}
