// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import { randomBytes } from './encoding';
import {
  SEAL_BYTES,
  SEAL_SUITE_XWING_V1,
  SEAL_VERSION,
  generateHybridKeyBundle,
  openSealedServerKey,
  sealServerKey,
} from './hybrid';

describe('0x02 hybrid seal', () => {
  it('round trips a server key with the documented framing', async () => {
    const bundle = await generateHybridKeyBundle();
    const serverKey = randomBytes(32);

    const sealed = await sealServerKey({
      serverKey,
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });

    expect(sealed.length).toBe(SEAL_BYTES);
    expect(sealed[0]).toBe(SEAL_VERSION);
    expect(sealed[1]).toBe(SEAL_SUITE_XWING_V1);

    const opened = await openSealedServerKey({
      sealedKey: sealed,
      privateKeyBundle: bundle.privateKey,
      keyVersion: 1,
      accountId: 42,
    });
    expect(opened).toEqual(serverKey);
  });

  it('binds the seal to account and key version through AAD', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealed = await sealServerKey({
      serverKey: randomBytes(32),
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });

    await expect(
      openSealedServerKey({
        sealedKey: sealed,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 43,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });

    await expect(
      openSealedServerKey({
        sealedKey: sealed,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 2,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });

  it('rejects a tampered seal', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealed = await sealServerKey({
      serverKey: randomBytes(32),
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });
    const tampered = new Uint8Array(sealed);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;

    await expect(
      openSealedServerKey({
        sealedKey: tampered,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });

  it('rejects an unsupported suite explicitly', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealed = await sealServerKey({
      serverKey: randomBytes(32),
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });
    const wrongSuite = new Uint8Array(sealed);
    wrongSuite[1] = 0x02;

    await expect(
      openSealedServerKey({
        sealedKey: wrongSuite,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'unsupported_suite' });
  });

  it('rejects a bad version and a wrong length', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealed = await sealServerKey({
      serverKey: randomBytes(32),
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });

    const wrongVersion = new Uint8Array(sealed);
    wrongVersion[0] = 0x01;
    await expect(
      openSealedServerKey({
        sealedKey: wrongVersion,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'invalid_blob' });

    await expect(
      openSealedServerKey({
        sealedKey: sealed.subarray(0, SEAL_BYTES - 1),
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'invalid_length' });
  });

  it('rejects a classical-only public key when sealing', async () => {
    await expect(
      sealServerKey({
        serverKey: randomBytes(32),
        publicKeyBundle: randomBytes(32),
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects a classical-only private key when opening', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealed = await sealServerKey({
      serverKey: randomBytes(32),
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 42,
    });

    await expect(
      openSealedServerKey({
        sealedKey: sealed,
        privateKeyBundle: bundle.privateKey.subarray(0, 32),
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'invalid_length' });
  });

  it('rejects a server key of the wrong length', async () => {
    const bundle = await generateHybridKeyBundle();
    await expect(
      sealServerKey({
        serverKey: randomBytes(16),
        publicKeyBundle: bundle.publicKey,
        keyVersion: 1,
        accountId: 42,
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('keeps several key versions independent under one key pair', async () => {
    const bundle = await generateHybridKeyBundle();
    const versionOne = randomBytes(32);
    const versionTwo = randomBytes(32);

    const sealedOne = await sealServerKey({
      serverKey: versionOne,
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 7,
    });
    const sealedTwo = await sealServerKey({
      serverKey: versionTwo,
      publicKeyBundle: bundle.publicKey,
      keyVersion: 2,
      accountId: 7,
    });

    await expect(
      openSealedServerKey({
        sealedKey: sealedOne,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 1,
        accountId: 7,
      }),
    ).resolves.toEqual(versionOne);
    await expect(
      openSealedServerKey({
        sealedKey: sealedTwo,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 2,
        accountId: 7,
      }),
    ).resolves.toEqual(versionTwo);
    await expect(
      openSealedServerKey({
        sealedKey: sealedOne,
        privateKeyBundle: bundle.privateKey,
        keyVersion: 2,
        accountId: 7,
      }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' });
  });
});
