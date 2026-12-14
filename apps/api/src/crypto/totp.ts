// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  TOTP_DIGITS,
  TOTP_STEP_SECONDS,
  TOTP_WINDOW_STEPS,
} from '@bothy/shared/config';

import { decryptBlob, encryptBlob } from './blob';
import {
  base64ToBytes,
  bytesToBase64,
  constantTimeEqualString,
  utf8,
} from './encoding';

/**
 * RFC 6238 TOTP (SHA-1, 30 second step, 6 digits, base32 secrets) and the
 * XChaCha20-Poly1305 at-rest format for the shared secret.
 *
 * The Worker uses `@noble/ciphers` for the cipher because Workers blocks
 * libsodium's dynamic WASM. The cipher, 24-byte nonce, HKDF-SHA256 info, and
 * `0x01` framing are identical to the client's libsodium-wrappers path.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_INFO = 'bothy/v1/totp';

/** Decode RFC 4648 base32. Padding is optional; whitespace is not accepted. */
export function decodeBase32(value: string): Uint8Array | null {
  const clean = value.replace(/=+$/, '').toUpperCase();
  if (clean.length === 0) {
    return null;
  }

  let buffer = 0;
  let bits = 0;
  const output: number[] = [];

  for (const character of clean) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) {
      return null;
    }
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >>> bits) & 0xff);
    }
  }

  return output.length === 0 ? null : new Uint8Array(output);
}

export function isValidBase32Secret(value: string): boolean {
  const decoded = decodeBase32(value);
  return decoded !== null && decoded.length > 0;
}

async function hotp(secret: Uint8Array, step: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    secret,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );

  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));

  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    ((mac[offset + 1] ?? 0) << 16) |
    ((mac[offset + 2] ?? 0) << 8) |
    (mac[offset + 3] ?? 0);

  const code = binary % 10 ** TOTP_DIGITS;
  return code.toString().padStart(TOTP_DIGITS, '0');
}

/** Generate the code for a specific wall-clock second. Tests use this too. */
export async function generateTotpCode(
  secret: string | Uint8Array,
  timeSeconds: number,
): Promise<string> {
  const bytes = typeof secret === 'string' ? decodeBase32(secret) : secret;
  if (bytes === null) {
    throw new Error('Invalid base32 TOTP secret');
  }
  return hotp(bytes, Math.floor(timeSeconds / TOTP_STEP_SECONDS));
}

/**
 * Verify a code inside the tight window and return the accepted time step, or
 * null. Callers must still enforce the strictly-increasing `totp_last_step`
 * replay guard before creating a session.
 */
export async function verifyTotpCode(
  secret: string | Uint8Array,
  code: string,
  timeSeconds: number,
  windowSteps: number = TOTP_WINDOW_STEPS,
): Promise<number | null> {
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(code)) {
    return null;
  }
  const bytes = typeof secret === 'string' ? decodeBase32(secret) : secret;
  if (bytes === null) {
    return null;
  }

  const currentStep = Math.floor(timeSeconds / TOTP_STEP_SECONDS);
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const step = currentStep + offset;
    if (step < 0) {
      continue;
    }
    const expected = await hotp(bytes, step);
    if (constantTimeEqualString(expected, code)) {
      return step;
    }
  }
  return null;
}

export async function deriveTotpAtRestKey(encKeyBase64: string): Promise<Uint8Array> {
  const ikm = base64ToBytes(encKeyBase64);
  if (ikm === null || ikm.length !== 32) {
    throw new Error('Invalid TOTP_ENC_KEY');
  }

  const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  // The Crypto Spec fixes only the info string; salt is the HKDF default
  // (empty). The M3 client must derive the same key with the same salt.
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: utf8(TOTP_INFO),
    },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

/** Encrypt a base32 TOTP secret into a base64 `0x01` blob. */
export async function encryptTotpSecret(
  encKeyBase64: string,
  secret: string,
): Promise<string> {
  const key = await deriveTotpAtRestKey(encKeyBase64);
  return bytesToBase64(encryptBlob(key, utf8(secret)));
}

/** Decrypt a base64 `0x01` blob back to the base32 TOTP secret. */
export async function decryptTotpSecret(
  encKeyBase64: string,
  blobBase64: string,
): Promise<string> {
  const blob = base64ToBytes(blobBase64);
  if (blob === null) {
    throw new Error('Invalid TOTP secret blob encoding');
  }
  const key = await deriveTotpAtRestKey(encKeyBase64);
  return new TextDecoder().decode(decryptBlob(key, blob));
}

/**
 * Deterministic fake salt for unknown usernames:
 * `HMAC-SHA256(TOTP_ENC_KEY, "bothy/v1/fake-salt:" + lowercase username)`,
 * truncated to 16 bytes. Same shape as a real salt.
 */
export async function fakeSalt(encKeyBase64: string, username: string): Promise<string> {
  const keyBytes = base64ToBytes(encKeyBase64);
  if (keyBytes === null || keyBytes.length !== 32) {
    throw new Error('Invalid TOTP_ENC_KEY');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const message = utf8(`bothy/v1/fake-salt:${username.toLowerCase()}`);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
  return bytesToBase64(mac.subarray(0, 16));
}
