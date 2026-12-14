// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  BOTHY_DB_NAME,
  openBothyDb,
  type StoredMessage,
} from './idb';
import {
  clearKeyCache,
  createMemoryKeyStore,
  getCachedAccountId,
  getCachedKeyVersion,
  getCachedServerKey,
  listCachedServerKeys,
  setCachedAccountId,
  setCachedKeyVersion,
  setCachedServerKey,
} from './key-store';

function filled(length: number, value: number): Uint8Array {
  return new Uint8Array(length).fill(value);
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

beforeEach(async () => {
  await deleteDatabase();
});

describe('bothy IndexedDB schema', () => {
  it('creates every store and message index', async () => {
    const database = await openBothyDb();
    try {
      expect([...database.objectStoreNames].sort()).toEqual([
        'channels',
        'media',
        'members',
        'messages',
        'meta',
        'outbox',
        'read_state',
      ]);

      const transaction = database.transaction('messages');
      const store = transaction.objectStore('messages');
      expect([...store.indexNames].sort()).toEqual(['byChannel', 'byId']);
      expect(store.index('byId').keyPath).toBe('id');
      expect(store.index('byChannel').keyPath).toEqual(['channelId', 'seq']);
      await transaction.done;
    } finally {
      database.close();
    }
  });

  it('reopens version 1 without recreating stores', async () => {
    const first = await openBothyDb();
    expect(first.version).toBe(1);
    first.close();

    const second = await openBothyDb();
    expect(second.version).toBe(1);
    expect(second.objectStoreNames.contains('messages')).toBe(true);
    second.close();
  });
});

describe('server key cache', () => {
  it('stores, reads, and lists key versions in order', async () => {
    const first = filled(32, 0x11);
    const second = filled(32, 0x22);

    await setCachedServerKey(2, second);
    await setCachedServerKey(1, first);

    await expect(getCachedServerKey(1)).resolves.toEqual(first);
    await expect(getCachedServerKey(2)).resolves.toEqual(second);
    await expect(getCachedServerKey(3)).resolves.toBeNull();

    const listed = await listCachedServerKeys();
    expect(listed.map((entry) => entry.version)).toEqual([1, 2]);
    expect(listed[0]?.key).toEqual(first);
    expect(listed[1]?.key).toEqual(second);
  });

  it('survives closing and reopening the database', async () => {
    const key = filled(32, 0x33);
    await setCachedServerKey(1, key);
    await setCachedKeyVersion(1);

    const reopened = await openBothyDb();
    try {
      const entry = await reopened.get('meta', 'serverKey:1');
      expect(entry?.value).toBeTypeOf('string');
      expect(await getCachedServerKey(1)).toEqual(key);
      await expect(getCachedKeyVersion()).resolves.toBe(1);
    } finally {
      reopened.close();
    }
  });

  it('clears server keys and keyVersion but keeps accountId and messages', async () => {
    const message: StoredMessage = {
      seq: 7,
      id: '00000000-0000-4000-8000-000000000001',
      channelId: 1,
      senderId: 2,
      keyVersion: 1,
      sentAt: '2026-12-11T09:00:00.000Z',
      kind: 'text',
      text: 'hello',
      media: null,
      gif: null,
      status: 'sent',
    };

    const database = await openBothyDb();
    try {
      await database.put('messages', message);
    } finally {
      database.close();
    }

    await setCachedServerKey(1, filled(32, 0x44));
    await setCachedKeyVersion(1);
    await setCachedAccountId(9);

    await clearKeyCache();

    await expect(listCachedServerKeys()).resolves.toEqual([]);
    await expect(getCachedKeyVersion()).resolves.toBeNull();
    await expect(getCachedAccountId()).resolves.toBe(9);

    const reopened = await openBothyDb();
    try {
      await expect(reopened.get('messages', 7)).resolves.toEqual(message);
    } finally {
      reopened.close();
    }
  });

  it('copies bytes in and out of the in-memory cache', async () => {
    // The memory store shares the key-store contract with IndexedDB; this
    // guards callers that hand it a buffer they later mutate.
    const store = createMemoryKeyStore();
    const key = filled(32, 0x55);

    await store.setCachedServerKey(1, key);
    key.fill(0);

    const stored = await store.getCachedServerKey(1);
    expect(stored).toEqual(filled(32, 0x55));

    if (stored !== null) {
      stored.fill(0);
    }
    await expect(store.getCachedServerKey(1)).resolves.toEqual(filled(32, 0x55));
  });
});
