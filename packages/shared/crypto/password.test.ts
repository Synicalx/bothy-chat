// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeAll, describe, expect, it } from 'vitest';

import { randomBytes } from './encoding';
import {
  generateHybridKeyBundle,
  openSealedServerKey,
  sealServerKey,
  unwrapPrivateKey,
  wrapPrivateKey,
} from './hybrid';
import type { DerivedKeys } from './password';
import { deriveKeysFromPassword, deriveMaster } from './password';

const PASSWORD = 'correct horse battery staple';
const SALT_A = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
const SALT_B = Uint8Array.of(15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0);

let firstDevice: DerivedKeys;
let secondDevice: DerivedKeys;

beforeAll(async () => {
  // Four Argon2id derivations total across this file: two masters with
  // different salts, and two full key derivations with the same salt.
  firstDevice = await deriveKeysFromPassword(PASSWORD, SALT_A);
  secondDevice = await deriveKeysFromPassword(PASSWORD, SALT_A);
});

describe('Argon2id password derivation', () => {
  it('derives a different master for a different salt', async () => {
    const masterA = await deriveMaster(PASSWORD, SALT_A);
    const masterB = await deriveMaster(PASSWORD, SALT_B);

    expect(masterA.length).toBe(32);
    expect(masterB.length).toBe(32);
    expect(masterA).not.toEqual(masterB);
  });

  it('rejects a salt of the wrong length', async () => {
    await expect(deriveMaster(PASSWORD, new Uint8Array(15))).rejects.toMatchObject({
      code: 'invalid_length',
    });
  });

  it('derives identical keys twice and separates auth from wrap', () => {
    // Two full derivations from the same password and salt also prove master
    // determinism: both derived keys are functions of that master only.
    expect(firstDevice.authKey.length).toBe(32);
    expect(firstDevice.wrappingKey.length).toBe(32);
    expect(firstDevice.authKey).toEqual(secondDevice.authKey);
    expect(firstDevice.wrappingKey).toEqual(secondDevice.wrappingKey);
    expect(firstDevice.authKey).not.toEqual(firstDevice.wrappingKey);
  });

  it('lets a fresh device unwrap the bundle and open a seal', async () => {
    const bundle = await generateHybridKeyBundle();
    const sealedPrivateKey = await wrapPrivateKey(
      firstDevice.wrappingKey,
      bundle.privateKey,
    );
    expect(sealedPrivateKey.length).toBe(2473);

    const privateKeyBundle = await unwrapPrivateKey(
      secondDevice.wrappingKey,
      sealedPrivateKey,
    );
    expect(privateKeyBundle).toEqual(bundle.privateKey);

    const serverKey = randomBytes(32);
    const seal = await sealServerKey({
      serverKey,
      publicKeyBundle: bundle.publicKey,
      keyVersion: 1,
      accountId: 9,
    });

    const opened = await openSealedServerKey({
      sealedKey: seal,
      privateKeyBundle,
      keyVersion: 1,
      accountId: 9,
    });
    expect(opened).toEqual(serverKey);
  });
});
