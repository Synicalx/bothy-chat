// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { prepareAccountCache } from './account-cache';
import { BOTHY_DB_NAME, openBothyDb } from './idb';
import {
  getCachedAccountId,
  getCachedServerKey,
  setCachedAccountId,
  setCachedServerKey,
} from './key-store';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

function key(): Uint8Array {
  return new Uint8Array(32).fill(7);
}

beforeEach(async () => {
  await deleteDatabase();
});

describe('prepareAccountCache', () => {
  it('preserves the cache when the same account signs in again', async () => {
    await setCachedAccountId(1);
    await setCachedServerKey(1, key());

    await prepareAccountCache(1);

    expect(await getCachedAccountId()).toBe(1);
    expect(await getCachedServerKey(1)).not.toBeNull();
  });

  it('clears cached keys and local data when a different account signs in', async () => {
    await setCachedAccountId(1);
    await setCachedServerKey(1, key());

    const database = await openBothyDb();
    await database.put('messages', {
      seq: 1,
      id: '00000000-0000-4000-8000-000000000001',
      channelId: 1,
      senderId: 1,
      keyVersion: 1,
      sentAt: '2026-12-15T09:00:00.000Z',
      kind: 'text',
      text: 'old account message',
      media: null,
      gif: null,
      status: 'sent',
    });
    database.close();

    await prepareAccountCache(2);

    expect(await getCachedAccountId()).toBe(2);
    expect(await getCachedServerKey(1)).toBeNull();

    const verify = await openBothyDb();
    expect(await verify.getAll('messages')).toEqual([]);
    expect(await verify.getAll('members')).toEqual([]);
    verify.close();
  });

  it('clears unowned cache before the first account is bound', async () => {
    await setCachedServerKey(1, key());

    await prepareAccountCache(3);

    expect(await getCachedAccountId()).toBe(3);
    expect(await getCachedServerKey(1)).toBeNull();
  });

  it('rejects an invalid account id', async () => {
    await expect(prepareAccountCache(0)).rejects.toThrow(/Invalid account id/);
    await expect(prepareAccountCache(1.5)).rejects.toThrow(/Invalid account id/);
  });
});
