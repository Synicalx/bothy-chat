// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import {
  BLOB_VERSION,
  NONCE_BYTES,
  decryptBlob,
  encryptBlob,
} from './blob';
import { CryptoError, randomBytes, utf8 } from './encoding';

describe('0x01 symmetric blob', () => {
  it('round trips plaintext with the documented framing', async () => {
    const key = randomBytes(32);
    const plaintext = utf8('hello bothy');

    const blob = await encryptBlob(key, plaintext);
    expect(blob[0]).toBe(BLOB_VERSION);
    expect(blob.length).toBe(1 + NONCE_BYTES + plaintext.length + 16);
    expect(blob.subarray(1, 1 + NONCE_BYTES).length).toBe(24);

    await expect(decryptBlob(key, blob)).resolves.toEqual(plaintext);
  });

  it('uses a fresh nonce for every blob', async () => {
    const key = randomBytes(32);
    const plaintext = utf8('same message');
    const first = await encryptBlob(key, plaintext);
    const second = await encryptBlob(key, plaintext);

    expect(first).not.toEqual(second);
    expect(first.subarray(1, 25)).not.toEqual(second.subarray(1, 25));
  });

  it('rejects a wrong version byte', async () => {
    const key = randomBytes(32);
    const blob = await encryptBlob(key, utf8('hello'));
    const wrongVersion = new Uint8Array(blob);
    wrongVersion[0] = 0x02;

    await expect(decryptBlob(key, wrongVersion)).rejects.toMatchObject({
      code: 'unsupported_version',
    });
  });

  it('rejects a blob shorter than the minimum length', async () => {
    const key = randomBytes(32);
    const blob = await encryptBlob(key, utf8('hello'));

    await expect(decryptBlob(key, blob.subarray(0, 40))).rejects.toMatchObject({
      code: 'invalid_length',
    });
  });

  it('rejects a wrong-size key', async () => {
    const blob = await encryptBlob(randomBytes(32), utf8('hello'));

    await expect(decryptBlob(randomBytes(31), blob)).rejects.toMatchObject({
      code: 'invalid_key',
    });
    await expect(encryptBlob(randomBytes(16), utf8('hello'))).rejects.toMatchObject({
      code: 'invalid_key',
    });
  });

  it('rejects a tampered tag without returning plaintext', async () => {
    const key = randomBytes(32);
    const blob = await encryptBlob(key, utf8('hello'));
    const tampered = new Uint8Array(blob);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;

    await expect(decryptBlob(key, tampered)).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBlob(key, tampered)).rejects.toMatchObject({
      code: 'decrypt_failed',
    });
  });

  it('rejects a wrong key', async () => {
    const blob = await encryptBlob(randomBytes(32), utf8('hello'));

    await expect(decryptBlob(randomBytes(32), blob)).rejects.toMatchObject({
      code: 'decrypt_failed',
    });
  });

  it('binds the blob to its AAD', async () => {
    const key = randomBytes(32);
    const aad = utf8('channel:1');
    const blob = await encryptBlob(key, utf8('hello'), aad);

    await expect(decryptBlob(key, blob, aad)).resolves.toEqual(utf8('hello'));
    await expect(decryptBlob(key, blob, utf8('channel:2'))).rejects.toMatchObject({
      code: 'decrypt_failed',
    });
  });
});
