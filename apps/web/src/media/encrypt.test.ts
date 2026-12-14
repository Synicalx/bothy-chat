// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';
import {
  BLOB_VERSION,
  NONCE_BYTES,
  TAG_BYTES,
  randomBytes,
  utf8,
} from '@bothy/shared/crypto';

import { decryptMediaBytes, encryptMediaBytes } from './encrypt';

// Copy out of the encoder realm so typed-array equality is realm-independent.
const PAYLOAD = Uint8Array.from(utf8('media payload bytes'));

describe('encryptMediaBytes', () => {
  it('round trips a blob through the shared 0x01 framing', async () => {
    const encrypted = await encryptMediaBytes(PAYLOAD);

    expect(encrypted.key).toHaveLength(32);
    expect(encrypted.ciphertext).toHaveLength(
      PAYLOAD.length + 1 + NONCE_BYTES + TAG_BYTES,
    );
    expect(encrypted.ciphertext[0]).toBe(BLOB_VERSION);

    const plaintext = await decryptMediaBytes(encrypted.key, encrypted.ciphertext);
    expect(plaintext).toEqual(PAYLOAD);
  });

  it('generates a fresh key and nonce for every call', async () => {
    const first = await encryptMediaBytes(PAYLOAD);
    const second = await encryptMediaBytes(PAYLOAD);

    expect(first.key).not.toEqual(second.key);
    expect(first.ciphertext).not.toEqual(second.ciphertext);
  });

  it('uses a supplied key', async () => {
    const key = randomBytes(32);
    const encrypted = await encryptMediaBytes(PAYLOAD, key);

    expect(encrypted.key).toBe(key);
    await expect(decryptMediaBytes(key, encrypted.ciphertext)).resolves.toEqual(
      PAYLOAD,
    );
  });
});

describe('decryptMediaBytes', () => {
  it('cannot be opened with a server key alone', async () => {
    const mediaKey = randomBytes(32);
    const encrypted = await encryptMediaBytes(PAYLOAD, mediaKey);

    // The server key is a different 32-byte symmetric key. A member who has it
    // but not the per-file key from the envelope can download the blob and
    // still cannot obtain any plaintext from it.
    await expect(
      decryptMediaBytes(randomBytes(32), encrypted.ciphertext),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
    await expect(
      decryptMediaBytes(mediaKey, encrypted.ciphertext),
    ).resolves.toEqual(PAYLOAD);
  });

  it('rejects a wrong key without returning plaintext', async () => {
    const encrypted = await encryptMediaBytes(PAYLOAD);

    let returned: Uint8Array | null = null;
    await expect(
      decryptMediaBytes(randomBytes(32), encrypted.ciphertext).then((value) => {
        returned = value;
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });

    expect(returned).toBeNull();
  });

  it('rejects a tampered ciphertext', async () => {
    const encrypted = await encryptMediaBytes(PAYLOAD);
    const tampered = new Uint8Array(encrypted.ciphertext);
    const last = tampered.length - 1;
    tampered[last] = (tampered[last] ?? 0) ^ 0xff;

    await expect(
      decryptMediaBytes(encrypted.key, tampered),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });

  it('rejects a key of the wrong length', async () => {
    const encrypted = await encryptMediaBytes(PAYLOAD);

    await expect(
      decryptMediaBytes(randomBytes(16), encrypted.ciphertext),
    ).rejects.toMatchObject({ code: 'invalid_key' });
  });
});
