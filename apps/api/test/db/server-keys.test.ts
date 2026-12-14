// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  compareAndSwapServerKeyVersion,
  getRotationState,
  getServerKey,
  getServerKeyVersion,
  insertMessage,
  insertServerKey,
  insertServerKeys,
  listAccountsMissingServerKey,
  listMissingServerKeyVersions,
  listServerKeysForAccount,
  rotateServerKeyVersion,
  setServerKeyVersion,
} from '../../src/db';
import {
  bytes,
  createTestAccount,
  createTestChannel,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('server key queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('reads zero before bootstrap and reads/writes the stored version', async () => {
    expect(await getServerKeyVersion(TEST_DB)).toBe(0);

    await setServerKeyVersion(TEST_DB, 3);
    expect(await getServerKeyVersion(TEST_DB)).toBe(3);

    await setServerKeyVersion(TEST_DB, 4);
    expect(await getServerKeyVersion(TEST_DB)).toBe(4);
  });

  it('inserts and reads one seal per account and version', async () => {
    const account = await createTestAccount();

    const seal = await insertServerKey(TEST_DB, {
      accountId: account.id,
      keyVersion: 1,
      sealedKey: 'sealed-1',
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    expect(seal).toEqual({
      accountId: account.id,
      keyVersion: 1,
      sealedKey: 'sealed-1',
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    expect(await getServerKey(TEST_DB, account.id, 1)).toEqual(seal);
    expect(await getServerKey(TEST_DB, account.id, 2)).toBeNull();

    await insertServerKey(TEST_DB, {
      accountId: account.id,
      keyVersion: 2,
      sealedKey: 'sealed-2',
      createdAt: '2026-12-11T12:01:00.000Z',
    });

    const seals = await listServerKeysForAccount(TEST_DB, account.id);
    expect(seals.map((row) => row.keyVersion)).toEqual([1, 2]);
  });

  it('rejects a duplicate account/version seal', async () => {
    const account = await createTestAccount();
    const input = {
      accountId: account.id,
      keyVersion: 1,
      sealedKey: 'sealed-1',
      createdAt: '2026-12-11T12:00:00.000Z',
    };

    await insertServerKey(TEST_DB, input);
    await expect(insertServerKey(TEST_DB, input)).rejects.toThrow();
    expect(await listServerKeysForAccount(TEST_DB, account.id)).toHaveLength(1);
  });

  it('inserts a batch and rolls the batch back on conflict', async () => {
    const alice = await createTestAccount();
    const bob = await createTestAccount(TEST_DB, { username: 'bob' });

    const count = await insertServerKeys(TEST_DB, [
      {
        accountId: alice.id,
        keyVersion: 1,
        sealedKey: 'alice-1',
        createdAt: '2026-12-11T12:00:00.000Z',
      },
      {
        accountId: bob.id,
        keyVersion: 1,
        sealedKey: 'bob-1',
        createdAt: '2026-12-11T12:00:00.000Z',
      },
    ]);
    expect(count).toBe(2);
    expect(await listServerKeysForAccount(TEST_DB, alice.id)).toHaveLength(1);
    expect(await listServerKeysForAccount(TEST_DB, bob.id)).toHaveLength(1);

    await expect(
      insertServerKeys(TEST_DB, [
        {
          accountId: bob.id,
          keyVersion: 2,
          sealedKey: 'bob-2',
          createdAt: '2026-12-11T12:01:00.000Z',
        },
        {
          accountId: alice.id,
          keyVersion: 1,
          sealedKey: 'duplicate',
          createdAt: '2026-12-11T12:01:00.000Z',
        },
      ]),
    ).rejects.toThrow();

    expect(await getServerKey(TEST_DB, bob.id, 2)).toBeNull();
  });

  it('finds active accounts missing a version and ignores disabled accounts', async () => {
    const alice = await createTestAccount();
    const bob = await createTestAccount(TEST_DB, { username: 'bob' });
    await createTestAccount(TEST_DB, { username: 'carol', status: 'disabled' });

    await insertServerKey(TEST_DB, {
      accountId: bob.id,
      keyVersion: 2,
      sealedKey: 'bob-2',
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    expect(await listAccountsMissingServerKey(TEST_DB, 2)).toEqual([
      { accountId: alice.id, username: 'alice' },
    ]);
    expect(await listAccountsMissingServerKey(TEST_DB, 3)).toEqual([
      { accountId: alice.id, username: 'alice' },
      { accountId: bob.id, username: 'bob' },
    ]);
  });

  it('finds versions in use that an account has not been granted', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id);

    await insertServerKey(TEST_DB, {
      accountId: account.id,
      keyVersion: 1,
      sealedKey: 'sealed-1',
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    await insertMessage(TEST_DB, {
      id: 'm1',
      channelId: channel.id,
      senderId: account.id,
      keyVersion: 1,
      ciphertext: bytes(1),
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    await insertMessage(TEST_DB, {
      id: 'm2',
      channelId: channel.id,
      senderId: account.id,
      keyVersion: 2,
      ciphertext: bytes(2),
      createdAt: '2026-12-11T12:00:01.000Z',
    });
    await setServerKeyVersion(TEST_DB, 3);

    expect(await listMissingServerKeyVersions(TEST_DB, account.id)).toEqual([
      2, 3,
    ]);

    await insertServerKey(TEST_DB, {
      accountId: account.id,
      keyVersion: 2,
      sealedKey: 'sealed-2',
      createdAt: '2026-12-11T12:01:00.000Z',
    });
    await insertServerKey(TEST_DB, {
      accountId: account.id,
      keyVersion: 3,
      sealedKey: 'sealed-3',
      createdAt: '2026-12-11T12:01:00.000Z',
    });

    expect(await listMissingServerKeyVersions(TEST_DB, account.id)).toEqual([]);
  });

  it('compare-and-swaps the version exactly once', async () => {
    await setServerKeyVersion(TEST_DB, 5);

    expect(await compareAndSwapServerKeyVersion(TEST_DB, 5, 6)).toBe(true);
    expect(await getServerKeyVersion(TEST_DB)).toBe(6);

    expect(await compareAndSwapServerKeyVersion(TEST_DB, 5, 7)).toBe(false);
    expect(await getServerKeyVersion(TEST_DB)).toBe(6);

    expect(await compareAndSwapServerKeyVersion(TEST_DB, 6, 7)).toBe(true);
    expect(await getServerKeyVersion(TEST_DB)).toBe(7);
  });

  it('rotates the version and state atomically, and loses cleanly on a stale CAS', async () => {
    await setServerKeyVersion(TEST_DB, 1);
    await expect(getRotationState(TEST_DB)).resolves.toBe('idle');

    const won = await rotateServerKeyVersion(TEST_DB, {
      expectedVersion: 1,
      nextVersion: 2,
      rotationState: 'granting',
    });
    expect(won).toBe(true);
    expect(await getServerKeyVersion(TEST_DB)).toBe(2);
    expect(await getRotationState(TEST_DB)).toBe('granting');

    const lost = await rotateServerKeyVersion(TEST_DB, {
      expectedVersion: 1,
      nextVersion: 3,
      rotationState: 'idle',
    });
    expect(lost).toBe(false);
    expect(await getServerKeyVersion(TEST_DB)).toBe(2);
    expect(await getRotationState(TEST_DB)).toBe('granting');
  });

  it('returns a batch row count of zero for an empty grant set', async () => {
    expect(await insertServerKeys(TEST_DB, [])).toBe(0);
    expect(await getServerKeyVersion(TEST_DB)).toBe(0);
  });
});
