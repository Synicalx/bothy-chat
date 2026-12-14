// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { TOTP_STEP_SECONDS } from '@bothy/shared/config';
import { describe, expect, it } from 'vitest';

import {
  BLOB_NONCE_BYTES,
  BLOB_VERSION,
  base64ToBytes,
  bytesToBase64,
  decryptBlob,
  decryptTotpSecret,
  encryptBlob,
  encryptTotpSecret,
  fakeSalt,
  generateTotpCode,
  randomBytes,
  utf8,
  verifyTotpCode,
} from '../../src/crypto';
import { TEST_TOTP_ENC_KEY } from '../helpers';
import { TEST_TOTP_SECRET } from './helpers';

const FIXED_TIME = 1_800_000_000;
const STEP = Math.floor(FIXED_TIME / TOTP_STEP_SECONDS);

describe('0x01 blob framing', () => {
  it('round trips XChaCha20-Poly1305 with a 24 byte nonce', () => {
    const key = randomBytes(32);
    const plaintext = utf8('hello bothy');
    const blob = encryptBlob(key, plaintext);

    expect(blob[0]).toBe(BLOB_VERSION);
    expect(blob.length).toBe(1 + BLOB_NONCE_BYTES + plaintext.length + 16);
    expect(decryptBlob(key, blob)).toEqual(plaintext);
  });

  it('rejects a tampered tag', () => {
    const key = randomBytes(32);
    const blob = encryptBlob(key, utf8('hello'));
    blob[blob.length - 1] = (blob[blob.length - 1] ?? 0) ^ 0xff;

    expect(() => decryptBlob(key, blob)).toThrow();
  });

  it('rejects an unknown version byte and short blobs', () => {
    const key = randomBytes(32);
    const blob = encryptBlob(key, utf8('hello'));
    blob[0] = 0x02;
    expect(() => decryptBlob(key, blob)).toThrow();

    expect(() => decryptBlob(key, new Uint8Array(40))).toThrow();
  });

  it('rejects the wrong key without returning partial plaintext', () => {
    const blob = encryptBlob(randomBytes(32), utf8('hello'));
    expect(() => decryptBlob(randomBytes(32), blob)).toThrow();
  });
});

describe('TOTP at rest', () => {
  it('round trips the base32 secret in a 0x01 blob', async () => {
    const encrypted = await encryptTotpSecret(TEST_TOTP_ENC_KEY, TEST_TOTP_SECRET);
    const blob = base64ToBytes(encrypted);

    expect(blob).not.toBeNull();
    expect(blob?.[0]).toBe(BLOB_VERSION);
    expect(blob?.length).toBe(1 + BLOB_NONCE_BYTES + TEST_TOTP_SECRET.length + 16);
    expect(encrypted).not.toContain(TEST_TOTP_SECRET);
    expect(await decryptTotpSecret(TEST_TOTP_ENC_KEY, encrypted)).toBe(TEST_TOTP_SECRET);
  });

  it('rejects a tampered secret blob', async () => {
    const encrypted = await encryptTotpSecret(TEST_TOTP_ENC_KEY, TEST_TOTP_SECRET);
    const blob = base64ToBytes(encrypted);
    if (blob === null) {
      throw new Error('Expected a blob');
    }
    blob[blob.length - 1] = (blob[blob.length - 1] ?? 0) ^ 0xff;

    await expect(
      decryptTotpSecret(TEST_TOTP_ENC_KEY, bytesToBase64(blob)),
    ).rejects.toThrow();
  });

  it('rejects decryption under a different TOTP_ENC_KEY', async () => {
    const otherKey = bytesToBase64(randomBytes(32));
    const encrypted = await encryptTotpSecret(TEST_TOTP_ENC_KEY, TEST_TOTP_SECRET);

    await expect(decryptTotpSecret(otherKey, encrypted)).rejects.toThrow();
  });
});

describe('TOTP verification', () => {
  it('accepts the current step and one step either side', async () => {
    const code = await generateTotpCode(TEST_TOTP_SECRET, FIXED_TIME);

    expect(await verifyTotpCode(TEST_TOTP_SECRET, code, FIXED_TIME)).toBe(STEP);
    expect(await verifyTotpCode(TEST_TOTP_SECRET, code, FIXED_TIME + TOTP_STEP_SECONDS)).toBe(
      STEP,
    );
    expect(await verifyTotpCode(TEST_TOTP_SECRET, code, FIXED_TIME - TOTP_STEP_SECONDS)).toBe(
      STEP,
    );
  });

  it('rejects codes outside the window and malformed codes', async () => {
    const code = await generateTotpCode(TEST_TOTP_SECRET, FIXED_TIME);

    expect(
      await verifyTotpCode(TEST_TOTP_SECRET, code, FIXED_TIME + 2 * TOTP_STEP_SECONDS),
    ).toBeNull();
    expect(
      await verifyTotpCode(TEST_TOTP_SECRET, code, FIXED_TIME - 2 * TOTP_STEP_SECONDS),
    ).toBeNull();
    expect(await verifyTotpCode(TEST_TOTP_SECRET, '12345', FIXED_TIME)).toBeNull();
    expect(await verifyTotpCode(TEST_TOTP_SECRET, 'abcdef', FIXED_TIME)).toBeNull();
  });
});

describe('fake salt', () => {
  it('is deterministic, case insensitive, and 16 bytes', async () => {
    const first = await fakeSalt(TEST_TOTP_ENC_KEY, 'alice');
    const second = await fakeSalt(TEST_TOTP_ENC_KEY, 'ALICE');
    const other = await fakeSalt(TEST_TOTP_ENC_KEY, 'bob');

    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(base64ToBytes(first)?.length).toBe(16);
  });
});
