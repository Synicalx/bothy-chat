// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEY_SUITE, MAX_SEALS_PER_REQUEST } from '@bothy/shared/config';

import type { PendingMember } from '@bothy/shared';
import { KeyServiceError } from './service';
import { bootstrapFirstKey } from './bootstrap';

const mocks = vi.hoisted(() => ({
  getKeysPending: vi.fn(),
  rotateKeys: vi.fn(),
  generateServerKey: vi.fn(),
  sealForAccount: vi.fn(),
  setCachedServerKey: vi.fn(),
  setCachedKeyVersion: vi.fn(),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getKeysPending: mocks.getKeysPending,
    rotateKeys: mocks.rotateKeys,
  };
});

vi.mock('./material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./material')>();
  return {
    ...actual,
    generateServerKey: mocks.generateServerKey,
    sealForAccount: mocks.sealForAccount,
  };
});

vi.mock('../db/key-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/key-store')>();
  return {
    ...actual,
    setCachedServerKey: mocks.setCachedServerKey,
    setCachedKeyVersion: mocks.setCachedKeyVersion,
  };
});

function member(id: number): PendingMember {
  return {
    id,
    publicKey: `public-key-${id}`,
    keySuite: KEY_SUITE,
    missingVersions: [],
  };
}

const serverKey = new Uint8Array(32).fill(5);

beforeEach(() => {
  mocks.getKeysPending.mockReset();
  mocks.rotateKeys.mockReset();
  mocks.generateServerKey.mockReset();
  mocks.sealForAccount.mockReset();
  mocks.setCachedServerKey.mockReset();
  mocks.setCachedKeyVersion.mockReset();

  mocks.getKeysPending.mockResolvedValue({
    keyVersion: 0,
    members: [member(1), member(2)],
  });
  mocks.generateServerKey.mockReturnValue(serverKey);
  mocks.sealForAccount.mockImplementation(async ({ accountId, keyVersion }) => {
    return `sealed-${accountId}-${keyVersion}`;
  });
  mocks.rotateKeys.mockResolvedValue({ keyVersion: 1, rotationState: 'idle' });
  mocks.setCachedServerKey.mockResolvedValue(undefined);
  mocks.setCachedKeyVersion.mockResolvedValue(undefined);
});

describe('bootstrapFirstKey', () => {
  it('does nothing for a member or when a key already exists', async () => {
    expect(await bootstrapFirstKey(1, 'member', 0)).toBeNull();
    expect(await bootstrapFirstKey(1, 'admin', 1)).toBeNull();
    expect(mocks.getKeysPending).not.toHaveBeenCalled();
    expect(mocks.rotateKeys).not.toHaveBeenCalled();
  });

  it('seals version one to every active member and caches it', async () => {
    const key = await bootstrapFirstKey(1, 'admin', 0);

    expect(key).toBe(serverKey);
    expect(mocks.sealForAccount).toHaveBeenCalledTimes(2);
    expect(mocks.rotateKeys).toHaveBeenCalledWith(0, 1, [
      { accountId: 1, sealedKey: 'sealed-1-1' },
      { accountId: 2, sealedKey: 'sealed-2-1' },
    ]);
    expect(mocks.setCachedServerKey).toHaveBeenCalledWith(1, serverKey);
    expect(mocks.setCachedKeyVersion).toHaveBeenCalledWith(1);
  });

  it('refuses more members than one rotation can seal', async () => {
    mocks.getKeysPending.mockResolvedValue({
      keyVersion: 0,
      members: Array.from(
        { length: MAX_SEALS_PER_REQUEST + 1 },
        (_, index) => member(index + 1),
      ),
    });

    await expect(bootstrapFirstKey(1, 'admin', 0)).rejects.toMatchObject({
      code: 'too_many_members',
    });
    expect(mocks.generateServerKey).not.toHaveBeenCalled();
  });

  it('refuses to bootstrap when the caller is not an active member', async () => {
    mocks.getKeysPending.mockResolvedValue({
      keyVersion: 0,
      members: [member(2)],
    });

    await expect(bootstrapFirstKey(1, 'admin', 0)).rejects.toBeInstanceOf(
      KeyServiceError,
    );
    expect(mocks.rotateKeys).not.toHaveBeenCalled();
  });
});
