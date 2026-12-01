import { isValidPrivateScalar } from './bitcoinAddressCodec';
import { BATCH_AFFINE_SIZE, targetHash160ToWords } from './fastBatchEngine';
import { createWasmSecpInstance, type WasmSecpInstance } from './wasmSecpKernel';

export interface ScanSubRangeOptions {
  startKey: bigint;
  endKey: bigint;
  targetHash160: Uint8Array;
  shouldStop: () => boolean;
  onBatchProcessed?: (deltaChecked: number) => void;
  reportBatchSize?: number;
}

let cachedWasm: WasmSecpInstance | null = null;

function getSharedWasmInstance(): WasmSecpInstance {
  if (!cachedWasm) {
    cachedWasm = createWasmSecpInstance();
  }
  return cachedWasm;
}

/**
 * High-speed synchronous sub-range scanner powered by the compiled
 * WebAssembly 9x29-bit Solinas + Symmetric (±i*G) Montgomery + 4-way v128 SIMD kernel.
 */
export function scanSubRange({
  startKey,
  endKey,
  targetHash160,
  shouldStop,
  onBatchProcessed,
  reportBatchSize = BATCH_AFFINE_SIZE,
}: ScanSubRangeOptions): bigint | null {
  const targetWords = targetHash160ToWords(targetHash160);
  if (!isValidPrivateScalar(startKey)) {
    throw new Error('Start key out of range');
  }
  if (!isValidPrivateScalar(endKey)) {
    throw new Error('End key out of range');
  }
  if (startKey > endKey) {
    return null;
  }

  const wasm = getSharedWasmInstance();
  wasm.setTargetWords(
    targetWords[0],
    targetWords[1],
    targetWords[2],
    targetWords[3],
    targetWords[4]
  );

  let localBatch = 0;
  const matched = wasm.scanWindow(startKey, endKey, shouldStop, (delta) => {
    localBatch += delta;
    if (localBatch >= reportBatchSize) {
      if (onBatchProcessed) {
        onBatchProcessed(localBatch);
      }
      localBatch = 0;
    }
  });

  if (localBatch > 0 && onBatchProcessed) {
    onBatchProcessed(localBatch);
  }

  return matched;
}
