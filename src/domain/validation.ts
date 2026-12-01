import {
  decodeP2pkhAddressToHash160,
  isValidPrivateScalar,
} from '../crypto/bitcoinAddressCodec';
import type {
  PerformanceModeId,
  PuzzleSource,
  ScanRequest,
  SearchStrategy,
} from './models';

export interface ValidationOutcome {
  request: ScanRequest | null;
  addressError: string | null;
  startHexError: string | null;
  endHexError: string | null;
  authorizationError: string | null;
  feasibilityWarning: string | null;
  isValid: boolean;
}

const FEASIBLE_BROWSER_BIT_THRESHOLD = 36;

export function parseHexScalar(raw: string): bigint {
  const cleaned = raw.trim().replace(/^0[xX]/, '');
  if (!cleaned) {
    throw new Error('Hex bound is required');
  }
  if (cleaned.length > 64) {
    throw new Error('Hex scalar exceeds 256 bits');
  }
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    throw new Error('Only hexadecimal characters (0-9, a-f) are allowed');
  }
  const value = BigInt(`0x${cleaned}`);
  if (!isValidPrivateScalar(value)) {
    throw new Error('Scalar must be between 1 and secp256k1 order N - 1');
  }
  return value;
}

function bitLength(n: bigint): number {
  return n <= 0n ? 0 : n.toString(2).length;
}

export interface ValidateScanInputParams {
  label: string;
  addressInput: string;
  startHexInput: string;
  endHexInput: string;
  mode: PerformanceModeId;
  strategy?: SearchStrategy;
  workerCount: number;
  maxCores: number;
  authorizationConfirmed: boolean;
  source: PuzzleSource;
  useWebGpu?: boolean;
}

export function validateScanInput(params: ValidateScanInputParams): ValidationOutcome {
  let addressError: string | null = null;
  let startHexError: string | null = null;
  let endHexError: string | null = null;

  const trimmedAddress = params.addressInput.trim();
  let decodedHash: Uint8Array | null = null;
  try {
    decodedHash = decodeP2pkhAddressToHash160(trimmedAddress);
  } catch (err) {
    addressError = err instanceof Error ? err.message : 'Invalid Bitcoin P2PKH address';
  }

  let startKey: bigint | null = null;
  try {
    startKey = parseHexScalar(params.startHexInput);
  } catch (err) {
    startHexError = err instanceof Error ? err.message : 'Invalid start hex bound';
  }

  let endKey: bigint | null = null;
  try {
    endKey = parseHexScalar(params.endHexInput);
  } catch (err) {
    endHexError = err instanceof Error ? err.message : 'Invalid end hex bound';
  }

  if (startKey !== null && endKey !== null && endKey < startKey) {
    endHexError = 'End key must be greater than or equal to start key';
  }

  const authorizationError = params.authorizationConfirmed
    ? null
    : 'Confirm authorization to proceed with offline verification.';

  if (
    addressError !== null ||
    startHexError !== null ||
    endHexError !== null ||
    authorizationError !== null ||
    decodedHash === null ||
    startKey === null ||
    endKey === null
  ) {
    return {
      request: null,
      addressError,
      startHexError,
      endHexError,
      authorizationError,
      feasibilityWarning: null,
      isValid: false,
    };
  }

  const span = endKey - startKey + 1n;
  const bits = bitLength(span);
  const feasibilityWarning =
    bits > FEASIBLE_BROWSER_BIT_THRESHOLD
      ? `Warning: this range spans ~2^${bits - 1} keys, which exceeds practical single-device verification limits.`
      : null;

  const clampedWorkers = Math.max(1, Math.min(params.workerCount, Math.max(1, params.maxCores)));

  const request: ScanRequest = {
    label: params.label.trim() || 'Custom Verification',
    targetAddress: trimmedAddress,
    targetHash160: decodedHash,
    startKey,
    endKey,
    startHexNormalized: startKey.toString(16),
    endHexNormalized: endKey.toString(16),
    mode: params.mode,
    strategy: params.strategy ?? 'LINEAR',
    workerCount: clampedWorkers,
    source: params.source,
    totalKeys: span,
    useWebGpu: params.useWebGpu ?? false,
  };

  return {
    request,
    addressError: null,
    startHexError: null,
    endHexError: null,
    authorizationError: null,
    feasibilityWarning,
    isValid: true,
  };
}
