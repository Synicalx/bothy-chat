// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Byte, base64, UTF-8, and constant-time helpers for the shared crypto module.
 *
 * Everything here uses platform primitives (`crypto.getRandomValues`,
 * `atob`/`btoa`, `TextEncoder`) and `Uint8Array`. No Node built-ins and no
 * alternate crypto implementation live outside this module.
 */

export type CryptoErrorCode =
  | 'invalid_input'
  | 'invalid_blob'
  | 'unsupported_version'
  | 'unsupported_suite'
  | 'invalid_length'
  | 'decrypt_failed'
  | 'invalid_key';

/**
 * Error type for every crypto failure. Messages stay generic: callers and
 * logs must never learn key material or plaintext from an error string.
 */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CryptoError';
    this.code = code;
  }
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new CryptoError('invalid_input', 'Invalid random byte length');
  }
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  // Chunk so a large array cannot overflow the argument list.
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/** Strict RFC 4648 base64. Returns null for malformed or unpadded input. */
export function base64ToBytes(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    return null;
  }
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) {
    length += part.length;
  }

  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/**
 * Constant-time byte comparison. Length is compared first; callers only use
 * this for fixed-size values (keys, hashes, tags) where length is not secret.
 */
export function constantTimeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}
