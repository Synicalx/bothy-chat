// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  KeysPendingResponse,
  KeysResponse,
  RotationState,
} from '@bothy/shared';
import {
  bytesToBase64,
  generateHybridKeyBundle,
  type HybridKeyBundle,
} from '@bothy/shared/crypto';

import { ApiClientError } from '../api/transport';
import { createMemoryKeyStore } from '../db/key-store';
import { generateServerKey, openServerKey, sealForAccount } from './material';
import { KeyService, KeyServiceError, type KeysApi } from './service';
import type { KeyCache } from './types';

let alice!: HybridKeyBundle;
let bob!: HybridKeyBundle;

beforeAll(async () => {
  alice = await generateHybridKeyBundle();
  bob = await generateHybridKeyBundle();
});

function keysBody(input: {
  keyVersion: number;
  rotationState: RotationState;
  seals?: Array<{ keyVersion: number; sealedKey: string }>;
}): KeysResponse {
  return {
    keyVersion: input.keyVersion,
    rotationState: input.rotationState,
    keySuite: 'xwing-v1',
    encPrivateKey: 'unused-in-service-tests',
    seals: input.seals ?? [],
  };
}

function pendingBody(
  members: Array<{
    id: number;
    publicKey: Uint8Array;
    missingVersions: number[];
  }>,
): KeysPendingResponse {
  return {
    keyVersion: 1,
    members: members.map((member) => ({
      id: member.id,
      publicKey: bytesToBase64(member.publicKey),
      keySuite: 'xwing-v1',
      missingVersions: member.missingVersions,
    })),
  };
}

interface TestApi extends KeysApi {
  getKeys: ReturnType<typeof vi.fn<KeysApi['getKeys']>>;
  getKeysPending: ReturnType<typeof vi.fn<KeysApi['getKeysPending']>>;
  grantKeys: ReturnType<typeof vi.fn<KeysApi['grantKeys']>>;
  rotateKeys: ReturnType<typeof vi.fn<KeysApi['rotateKeys']>>;
}

function createApi(): TestApi {
  return {
    getKeys: vi.fn<KeysApi['getKeys']>(),
    getKeysPending: vi.fn<KeysApi['getKeysPending']>(),
    grantKeys: vi.fn<KeysApi['grantKeys']>(),
    rotateKeys: vi.fn<KeysApi['rotateKeys']>(),
  };
}

async function seal(
  serverKey: Uint8Array,
  publicKey: Uint8Array,
  keyVersion: number,
  accountId: number,
): Promise<string> {
  return sealForAccount({
    serverKey,
    publicKeyBase64: bytesToBase64(publicKey),
    keyVersion,
    accountId,
  });
}

async function cacheWithAccount(id: number): Promise<KeyCache> {
  const cache = createMemoryKeyStore();
  await cache.setCachedAccountId(id);
  return cache;
}

describe('KeyService hydrate', () => {
  it('opens uncached seals and records the held version', async () => {
    const serverKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({
        keyVersion: 1,
        rotationState: 'idle',
        seals: [{ keyVersion: 1, sealedKey: await seal(serverKey, alice.publicKey, 1, 1) }],
      }),
    );

    const service = new KeyService(api, cache);
    const status = await service.hydrate(alice.privateKey);

    expect(status).toEqual({
      keyVersion: 1,
      serverKeyVersion: 1,
      rotationState: 'idle',
      hasKeys: true,
      needsUnlock: false,
    });
    await expect(service.getServerKey(1)).resolves.toEqual(serverKey);
    await expect(service.hasServerKey(1)).resolves.toBe(true);
    await expect(cache.getCachedKeyVersion()).resolves.toBe(1);
  });

  it('reuses cached keys without the private bundle', async () => {
    const serverKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    const api = createApi();
    const body = keysBody({
      keyVersion: 1,
      rotationState: 'idle',
      seals: [{ keyVersion: 1, sealedKey: await seal(serverKey, alice.publicKey, 1, 1) }],
    });
    api.getKeys.mockResolvedValue(body);

    await new KeyService(api, cache).hydrate(alice.privateKey);

    const reopened = new KeyService(api, cache);
    const status = await reopened.hydrate(null);

    expect(status.hasKeys).toBe(true);
    expect(status.needsUnlock).toBe(false);
    await expect(reopened.getServerKey(1)).resolves.toEqual(serverKey);
  });

  it('reports unlock, without throwing, when a seal exists and the bundle is absent', async () => {
    const cache = createMemoryKeyStore();
    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({
        keyVersion: 1,
        rotationState: 'idle',
        seals: [
          {
            keyVersion: 1,
            sealedKey: await seal(generateServerKey(), alice.publicKey, 1, 1),
          },
        ],
      }),
    );

    const status = await new KeyService(api, cache).hydrate(null);

    expect(status.hasKeys).toBe(false);
    expect(status.needsUnlock).toBe(true);
    expect(status.keyVersion).toBe(0);
  });

  it('does not throw when a seal cannot be opened by this bundle', async () => {
    const cache = await cacheWithAccount(1);
    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({
        keyVersion: 1,
        rotationState: 'idle',
        seals: [
          {
            keyVersion: 1,
            sealedKey: await seal(generateServerKey(), bob.publicKey, 1, 1),
          },
        ],
      }),
    );

    const status = await new KeyService(api, cache).hydrate(alice.privateKey);

    expect(status.hasKeys).toBe(false);
    expect(status.needsUnlock).toBe(true);
  });
});

describe('KeyService grantPending', () => {
  it('writes every held version a member is missing', async () => {
    const versionOne = generateServerKey();
    const versionTwo = generateServerKey();
    const cache = createMemoryKeyStore();
    await cache.setCachedServerKey(1, versionOne);
    await cache.setCachedServerKey(2, versionTwo);

    const api = createApi();
    api.getKeysPending.mockResolvedValue(
      pendingBody([{ id: 2, publicKey: bob.publicKey, missingVersions: [1, 2, 3] }]),
    );
    api.grantKeys.mockResolvedValue({ written: 2, skipped: 0 });

    const result = await new KeyService(api, cache).grantPending();

    expect(result).toEqual({ written: 2, skipped: 0 });
    expect(api.grantKeys).toHaveBeenCalledTimes(1);

    const seals = api.grantKeys.mock.calls[0]?.[0] ?? [];
    expect(seals.map((entry) => entry.keyVersion)).toEqual([1, 2]);

    for (const entry of seals) {
      const expected = entry.keyVersion === 1 ? versionOne : versionTwo;
      await expect(
        openServerKey({
          sealedKeyBase64: entry.sealedKey,
          privateKeyBundle: bob.privateKey,
          keyVersion: entry.keyVersion,
          accountId: 2,
        }),
      ).resolves.toEqual(expected);
    }
  });

  it('does nothing when the client holds no keys', async () => {
    const cache = createMemoryKeyStore();
    const api = createApi();

    await expect(new KeyService(api, cache).grantPending()).resolves.toEqual({
      written: 0,
      skipped: 0,
    });
    expect(api.getKeysPending).not.toHaveBeenCalled();
    expect(api.grantKeys).not.toHaveBeenCalled();
  });

  it('chunks a large grant at the server batch cap', async () => {
    const serverKey = generateServerKey();
    const cache = createMemoryKeyStore();
    await cache.setCachedServerKey(1, serverKey);

    const members = Array.from({ length: 65 }, (_unused, index) => ({
      id: index + 2,
      publicKey: bob.publicKey,
      missingVersions: [1],
    }));

    const api = createApi();
    api.getKeysPending.mockResolvedValue(pendingBody(members));
    api.grantKeys
      .mockResolvedValueOnce({ written: 64, skipped: 0 })
      .mockResolvedValueOnce({ written: 1, skipped: 0 });

    const result = await new KeyService(api, cache).grantPending();

    expect(result).toEqual({ written: 65, skipped: 0 });
    expect(api.grantKeys).toHaveBeenCalledTimes(2);
    expect(api.grantKeys.mock.calls[0]?.[0]).toHaveLength(64);
    expect(api.grantKeys.mock.calls[1]?.[0]).toHaveLength(1);
  });
});

describe('KeyService rotateIfPending', () => {
  it('claims the next version and seals every active member', async () => {
    const currentKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    await cache.setCachedServerKey(1, currentKey);

    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({
        keyVersion: 1,
        rotationState: 'pending',
        seals: [{ keyVersion: 1, sealedKey: await seal(currentKey, alice.publicKey, 1, 1) }],
      }),
    );
    api.getKeysPending.mockResolvedValue(
      pendingBody([
        { id: 1, publicKey: alice.publicKey, missingVersions: [] },
        { id: 2, publicKey: bob.publicKey, missingVersions: [] },
      ]),
    );
    api.rotateKeys.mockResolvedValue({ keyVersion: 2, rotationState: 'idle' });

    const service = new KeyService(api, cache);
    const status = await service.rotateIfPending(alice.privateKey);

    expect(status).toEqual({
      keyVersion: 2,
      serverKeyVersion: 2,
      rotationState: 'idle',
      hasKeys: true,
      needsUnlock: false,
    });

    expect(api.rotateKeys).toHaveBeenCalledTimes(1);
    const call = api.rotateKeys.mock.calls[0];
    if (call === undefined) {
      throw new Error('Expected a rotate call');
    }
    const [fromVersion, toVersion, seals] = call;
    expect(fromVersion).toBe(1);
    expect(toVersion).toBe(2);
    expect(seals).toHaveLength(2);
    expect(new Set(seals.map((entry) => entry.accountId))).toEqual(new Set([1, 2]));

    const newKey = await service.getServerKey(2);
    expect(newKey).not.toBeNull();
    await expect(cache.getCachedKeyVersion()).resolves.toBe(2);

    const aliceSeal = seals.find((entry) => entry.accountId === 1);
    const bobSeal = seals.find((entry) => entry.accountId === 2);
    if (aliceSeal === undefined || bobSeal === undefined || newKey === null) {
      throw new Error('Expected both rotation seals');
    }

    await expect(
      openServerKey({
        sealedKeyBase64: aliceSeal.sealedKey,
        privateKeyBundle: alice.privateKey,
        keyVersion: 2,
        accountId: 1,
      }),
    ).resolves.toEqual(newKey);

    await expect(
      openServerKey({
        sealedKeyBase64: bobSeal.sealedKey,
        privateKeyBundle: bob.privateKey,
        keyVersion: 2,
        accountId: 2,
      }),
    ).resolves.toEqual(newKey);
  });

  it('does not act when the server is not pending', async () => {
    const cache = await cacheWithAccount(1);
    await cache.setCachedServerKey(1, generateServerKey());

    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({ keyVersion: 1, rotationState: 'idle' }),
    );

    const status = await new KeyService(api, cache).rotateIfPending(alice.privateKey);

    expect(status.rotationState).toBe('idle');
    expect(api.getKeysPending).not.toHaveBeenCalled();
    expect(api.rotateKeys).not.toHaveBeenCalled();
  });

  it('refuses to split a rotation over the member cap', async () => {
    const cache = await cacheWithAccount(1);
    await cache.setCachedServerKey(1, generateServerKey());

    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({ keyVersion: 1, rotationState: 'pending' }),
    );
    api.getKeysPending.mockResolvedValue(
      pendingBody(
        Array.from({ length: 65 }, (_unused, index) => ({
          id: index + 2,
          publicKey: bob.publicKey,
          missingVersions: [],
        })),
      ),
    );

    await expect(
      new KeyService(api, cache).rotateIfPending(alice.privateKey),
    ).rejects.toMatchObject({ code: 'too_many_members' });
    expect(api.rotateKeys).not.toHaveBeenCalled();
  });

  it('adopts the winner seal after a conflict without rotating twice', async () => {
    const currentKey = generateServerKey();
    const winnerKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    await cache.setCachedServerKey(1, currentKey);

    const api = createApi();
    api.getKeys
      .mockResolvedValueOnce(
        keysBody({
          keyVersion: 1,
          rotationState: 'pending',
          seals: [
            { keyVersion: 1, sealedKey: await seal(currentKey, alice.publicKey, 1, 1) },
          ],
        }),
      )
      .mockResolvedValueOnce(
        keysBody({
          keyVersion: 2,
          rotationState: 'idle',
          seals: [
            { keyVersion: 1, sealedKey: await seal(currentKey, alice.publicKey, 1, 1) },
            { keyVersion: 2, sealedKey: await seal(winnerKey, alice.publicKey, 2, 1) },
          ],
        }),
      );

    api.getKeysPending.mockResolvedValue(
      pendingBody([
        { id: 1, publicKey: alice.publicKey, missingVersions: [] },
        { id: 2, publicKey: bob.publicKey, missingVersions: [] },
      ]),
    );
    api.rotateKeys.mockRejectedValue(new ApiClientError('api', 'conflict'));

    const service = new KeyService(api, cache);
    const status = await service.rotateIfPending(alice.privateKey);

    expect(status).toEqual({
      keyVersion: 2,
      serverKeyVersion: 2,
      rotationState: 'idle',
      hasKeys: true,
      needsUnlock: false,
    });
    expect(api.rotateKeys).toHaveBeenCalledTimes(1);
    expect(api.getKeys).toHaveBeenCalledTimes(2);
    await expect(service.getServerKey(2)).resolves.toEqual(winnerKey);
  });
});

describe('KeyService maintain', () => {
  it('refreshes after a grant is written', async () => {
    const currentKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    await cache.setCachedServerKey(1, currentKey);

    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({ keyVersion: 1, rotationState: 'granting' }),
    );
    api.getKeysPending.mockResolvedValue(
      pendingBody([{ id: 2, publicKey: bob.publicKey, missingVersions: [1] }]),
    );
    api.grantKeys.mockResolvedValue({ written: 1, skipped: 0 });

    const status = await new KeyService(api, cache).maintain(alice.privateKey);

    expect(status.rotationState).toBe('granting');
    expect(api.getKeys).toHaveBeenCalledTimes(2);
    expect(api.grantKeys).toHaveBeenCalledTimes(1);
  });
});

describe('KeyService waitForGrant', () => {
  it('resolves when a seal appears', async () => {
    const serverKey = generateServerKey();
    const cache = await cacheWithAccount(1);
    const api = createApi();
    api.getKeys
      .mockResolvedValueOnce(keysBody({ keyVersion: 1, rotationState: 'idle' }))
      .mockResolvedValueOnce(
        keysBody({
          keyVersion: 1,
          rotationState: 'idle',
          seals: [
            { keyVersion: 1, sealedKey: await seal(serverKey, alice.publicKey, 1, 1) },
          ],
        }),
      );

    const status = await new KeyService(api, cache).waitForGrant(alice.privateKey, 5);

    expect(status.hasKeys).toBe(true);
    expect(api.getKeys).toHaveBeenCalledTimes(2);
  });

  it('resolves with unlock pending when no bundle can open the seal', async () => {
    const cache = createMemoryKeyStore();
    const api = createApi();
    api.getKeys.mockResolvedValue(
      keysBody({
        keyVersion: 1,
        rotationState: 'idle',
        seals: [
          {
            keyVersion: 1,
            sealedKey: await seal(generateServerKey(), alice.publicKey, 1, 1),
          },
        ],
      }),
    );

    const status = await new KeyService(api, cache).waitForGrant(null, 5);

    expect(status.needsUnlock).toBe(true);
  });

  it('rejects on abort without leaving a timer behind', async () => {
    const cache = await cacheWithAccount(1);
    const api = createApi();
    api.getKeys.mockResolvedValue(keysBody({ keyVersion: 1, rotationState: 'idle' }));

    const controller = new AbortController();
    const promise = new KeyService(api, cache).waitForGrant(
      alice.privateKey,
      60_000,
      controller.signal,
    );
    controller.abort();

    const error = await promise.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(KeyServiceError);
    if (!(error instanceof KeyServiceError)) {
      throw new Error('Expected KeyServiceError');
    }
    expect(error.code).toBe('aborted');
  });
});
