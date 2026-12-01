import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_LOOKUP[BASE58_ALPHABET.charCodeAt(i)] = i;
}

export const CURVE_ORDER: bigint = secp256k1.Point.CURVE().n;
export const GENERATOR = secp256k1.Point.BASE;

export function isValidPrivateScalar(key: bigint): boolean {
  return key > 0n && key < CURVE_ORDER;
}

export function bigIntTo32Bytes(value: bigint): Uint8Array {
  if (value < 0n) {
    throw new Error('Scalar must be non-negative');
  }
  const out = new Uint8Array(32);
  let remaining = value;
  for (let i = 31; i >= 0 && remaining > 0n; i--) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  if (remaining > 0n) {
    throw new Error('Scalar exceeds 256 bits');
  }
  return out;
}

export function doubleSha256(input: Uint8Array): Uint8Array {
  return sha256(sha256(input));
}

export function hash160(input: Uint8Array): Uint8Array {
  return ripemd160(sha256(input));
}

export function encodeBase58(input: Uint8Array): string {
  let value = 0n;
  for (let i = 0; i < input.length; i++) {
    value = (value << 8n) | BigInt(input[i]);
  }
  const chars: string[] = [];
  while (value > 0n) {
    const remainder = Number(value % 58n);
    value /= 58n;
    chars.push(BASE58_ALPHABET[remainder]);
  }
  for (let i = 0; i < input.length; i++) {
    if (input[i] === 0) {
      chars.push('1');
    } else {
      break;
    }
  }
  return chars.reverse().join('');
}

export function decodeBase58(input: string): Uint8Array {
  let leadingOnes = 0;
  while (leadingOnes < input.length && input[leadingOnes] === '1') {
    leadingOnes++;
  }

  let value = 0n;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const digit = code < 128 ? BASE58_LOOKUP[code] : -1;
    if (digit < 0) {
      throw new Error(`Invalid Base58 character '${input[i]}'`);
    }
    value = value * 58n + BigInt(digit);
  }

  const rawBytes: number[] = [];
  while (value > 0n) {
    rawBytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  rawBytes.reverse();

  const out = new Uint8Array(leadingOnes + rawBytes.length);
  for (let i = 0; i < rawBytes.length; i++) {
    out[leadingOnes + i] = rawBytes[i];
  }
  return out;
}

export function deriveCompressedPublicKey(privateKey: bigint): Uint8Array {
  if (!isValidPrivateScalar(privateKey)) {
    throw new Error('Private scalar must satisfy 1 <= k < secp256k1.N');
  }
  return GENERATOR.multiply(privateKey).toBytes(true);
}

export function deriveCompressedHash160(privateKey: bigint): Uint8Array {
  return hash160(deriveCompressedPublicKey(privateKey));
}

export function deriveCompressedP2pkhAddress(privateKey: bigint): string {
  const h160 = deriveCompressedHash160(privateKey);
  const payload = new Uint8Array(25);
  payload[0] = 0x00;
  payload.set(h160, 1);
  const checksum = doubleSha256(payload.subarray(0, 21));
  payload.set(checksum.subarray(0, 4), 21);
  return encodeBase58(payload);
}

export function deriveCompressedWif(privateKey: bigint): string {
  if (!isValidPrivateScalar(privateKey)) {
    throw new Error('Private scalar must satisfy 1 <= k < secp256k1.N');
  }
  const payload = new Uint8Array(38);
  payload[0] = 0x80;
  payload.set(bigIntTo32Bytes(privateKey), 1);
  payload[33] = 0x01;
  const checksum = doubleSha256(payload.subarray(0, 34));
  payload.set(checksum.subarray(0, 4), 34);
  return encodeBase58(payload);
}

export function decodeP2pkhAddressToHash160(address: string): Uint8Array {
  const trimmed = address.trim();
  if (!trimmed) {
    throw new Error('Address cannot be empty');
  }
  const decoded = decodeBase58(trimmed);
  if (decoded.length !== 25) {
    throw new Error(`Legacy P2PKH address must decode to 25 bytes (got ${decoded.length})`);
  }
  if (decoded[0] !== 0x00) {
    throw new Error("Only legacy mainnet P2PKH addresses (version 0x00, starting with '1') are supported");
  }
  const expectedChecksum = doubleSha256(decoded.subarray(0, 21));
  for (let i = 0; i < 4; i++) {
    if (decoded[21 + i] !== expectedChecksum[i]) {
      throw new Error('Invalid Base58Check checksum');
    }
  }
  return decoded.slice(1, 21);
}

export function bytesEqual20(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== 20 || b.length !== 20) return false;
  for (let i = 0; i < 20; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
