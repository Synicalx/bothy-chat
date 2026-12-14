// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { CryptoError, randomBytes } from './encoding';

/**
 * TOTP secret helpers. Secrets are generated locally, shown once as an
 * `otpauth://` URI, and sent to the server over TLS at setup/join/reset.
 * Never log or echo a secret.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_SECRET_BYTES = 20;
const DEFAULT_DIGITS = 6;
const DEFAULT_PERIOD = 30;

export function encodeBase32(bytes: Uint8Array): string {
  let output = '';
  let buffer = 0;
  let bits = 0;

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(buffer >>> bits) & 31] ?? '';
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31] ?? '';
  }
  return output;
}

/** Decode RFC 4648 base32. Case-insensitive, optional `=` padding. */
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

  // Any leftover bits are padding and must be zero for a canonical encoding.
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    return null;
  }

  return output.length === 0 ? null : new Uint8Array(output);
}

export function generateTotpSecret(): Uint8Array {
  return randomBytes(TOTP_SECRET_BYTES);
}

export interface OtpauthInput {
  readonly issuer: string;
  readonly account: string;
  readonly secret: string;
  readonly digits?: number;
  readonly period?: number;
}

export function buildOtpauthUri(input: OtpauthInput): string {
  const secretBytes = decodeBase32(input.secret);
  if (secretBytes === null) {
    throw new CryptoError('invalid_input', 'Invalid base32 TOTP secret');
  }
  if (input.issuer.length === 0 || input.account.length === 0) {
    throw new CryptoError('invalid_input', 'Issuer and account are required');
  }

  const digits = input.digits ?? DEFAULT_DIGITS;
  const period = input.period ?? DEFAULT_PERIOD;
  if (!Number.isSafeInteger(digits) || digits <= 0 || !Number.isSafeInteger(period) || period <= 0) {
    throw new CryptoError('invalid_input', 'Invalid TOTP digits or period');
  }

  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const secret = encodeBase32(secretBytes);
  return (
    `otpauth://totp/${label}` +
    `?secret=${secret}` +
    `&issuer=${encodeURIComponent(input.issuer)}` +
    `&algorithm=SHA1&digits=${digits}&period=${period}`
  );
}
