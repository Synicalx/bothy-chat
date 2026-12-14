// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  decodeBase32,
} from '@bothy/shared/crypto';

import {
  KeyMaterialError,
  createAccountMaterial,
  deriveLoginMaterial,
  generateServerKey,
  openPrivateKeyBundle,
  openServerKey,
  sealForAccount,
  type AccountMaterialResult,
} from './material';

const PASSWORD = 'correct horse battery staple';

let created!: AccountMaterialResult;

beforeAll(async () => {
  created = await createAccountMaterial(PASSWORD);
});

describe('createAccountMaterial', () => {
  it('produces every value at the length the API expects', () => {
    expect(base64ToBytes(created.salt)?.length).toBe(16);
    expect(base64ToBytes(created.authKey)?.length).toBe(32);
    expect(base64ToBytes(created.publicKey)?.length).toBe(1216);
    expect(created.privateKeyBundle.length).toBe(2432);
    expect(base64ToBytes(created.encPrivateKey)?.length).toBe(2473);
    expect(decodeBase32(created.totpSecret)?.length).toBe(20);
    expect(created.wrappingKey.length).toBe(32);
  });

  it('uses the 0x01 wrapper and separates authKey from wrappingKey', () => {
    const wrapped = base64ToBytes(created.encPrivateKey);
    expect(wrapped?.[0]).toBe(0x01);
    expect(bytesToBase64(created.wrappingKey)).not.toBe(created.authKey);
  });
});

describe('login material', () => {
  it('derives identical keys on another device and opens the bundle', async () => {
    const login = await deriveLoginMaterial(PASSWORD, created.salt);

    expect(login.authKey).toBe(created.authKey);
    expect(login.wrappingKey).toEqual(created.wrappingKey);

    const opened = await openPrivateKeyBundle(login.wrappingKey, created.encPrivateKey);
    expect(opened).toEqual(created.privateKeyBundle);
  });

  it('fails cleanly with the wrong password', async () => {
    const login = await deriveLoginMaterial('wrong password', created.salt);

    const error = await openPrivateKeyBundle(
      login.wrappingKey,
      created.encPrivateKey,
    ).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(KeyMaterialError);
    if (!(error instanceof KeyMaterialError)) {
      throw new Error('Expected KeyMaterialError');
    }
    expect(error.code).toBe('decrypt_failed');
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain('wrong password');
  });
});

describe('server key seals', () => {
  it('round trips a server key and binds it to version and account', async () => {
    const serverKey = generateServerKey();
    expect(serverKey.length).toBe(32);

    const sealedKey = await sealForAccount({
      serverKey,
      publicKeyBase64: created.publicKey,
      keyVersion: 1,
      accountId: 5,
    });

    const sealedBytes = base64ToBytes(sealedKey);
    expect(sealedBytes?.length).toBe(1194);
    expect(sealedBytes?.[0]).toBe(0x02);
    expect(sealedBytes?.[1]).toBe(0x01);

    await expect(
      openServerKey({
        sealedKeyBase64: sealedKey,
        privateKeyBundle: created.privateKeyBundle,
        keyVersion: 1,
        accountId: 5,
      }),
    ).resolves.toEqual(serverKey);

    // AAD binds the seal to its version and account.
    await expect(
      openServerKey({
        sealedKeyBase64: sealedKey,
        privateKeyBundle: created.privateKeyBundle,
        keyVersion: 2,
        accountId: 5,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });

    await expect(
      openServerKey({
        sealedKeyBase64: sealedKey,
        privateKeyBundle: created.privateKeyBundle,
        keyVersion: 1,
        accountId: 6,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });

  it('rejects a tampered seal', async () => {
    const sealedKey = await sealForAccount({
      serverKey: generateServerKey(),
      publicKeyBase64: created.publicKey,
      keyVersion: 1,
      accountId: 5,
    });

    const bytes = base64ToBytes(sealedKey);
    if (bytes === null) {
      throw new Error('Expected a sealed key');
    }
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;

    await expect(
      openServerKey({
        sealedKeyBase64: bytesToBase64(bytes),
        privateKeyBundle: created.privateKeyBundle,
        keyVersion: 1,
        accountId: 5,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });
});

describe('reset material', () => {
  it('creates a fresh salt and hybrid bundle', async () => {
    const reset = await createAccountMaterial(PASSWORD);

    expect(reset.salt).not.toBe(created.salt);
    expect(reset.publicKey).not.toBe(created.publicKey);
    expect(reset.privateKeyBundle).not.toEqual(created.privateKeyBundle);
    expect(reset.encPrivateKey).not.toBe(created.encPrivateKey);
  });
});

describe('input validation', () => {
  it('rejects a malformed salt without deriving anything', async () => {
    await expect(deriveLoginMaterial(PASSWORD, 'AAAA')).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('rejects a wrongly framed wrapped private key', async () => {
    const wrongVersion = base64ToBytes(created.encPrivateKey);
    if (wrongVersion === null) {
      throw new Error('Expected a wrapped key');
    }
    wrongVersion[0] = 0x02;

    await expect(
      openPrivateKeyBundle(created.wrappingKey, bytesToBase64(wrongVersion)),
    ).rejects.toMatchObject({ code: 'bad_blob' });
  });

  it('rejects a malformed public key before sealing', async () => {
    await expect(
      sealForAccount({
        serverKey: generateServerKey(),
        publicKeyBase64: bytesToBase64(new Uint8Array(1215)),
        keyVersion: 1,
        accountId: 5,
      }),
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('rejects a malformed seal before opening', async () => {
    await expect(
      openServerKey({
        sealedKeyBase64: bytesToBase64(new Uint8Array(1193)),
        privateKeyBundle: created.privateKeyBundle,
        keyVersion: 1,
        accountId: 5,
      }),
    ).rejects.toMatchObject({ code: 'bad_blob' });
  });
});
