// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { BOTHY_DB_NAME, openBothyDb } from './idb';
import { BOTHY_STORE_NAMES, clearLocalData } from './clear';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

async function seedEveryStore(): Promise<void> {
  const database = await openBothyDb();
  try {
    await database.put('messages', {
      seq: 1,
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
    });
    await database.put('channels', {
      id: 1,
      name: 'general',
      topic: null,
      position: 0,
      archivedAt: null,
    });
    await database.put('members', {
      id: 2,
      username: 'alex',
      role: 'admin',
      avatarMediaId: null,
      status: 'active',
    });
    await database.put('outbox', {
      id: '00000000-0000-4000-8000-000000000002',
      channelId: 1,
      envelope: {
        v: 1,
        id: '00000000-0000-4000-8000-000000000002',
        channelId: 1,
        senderId: 2,
        sentAt: '2026-12-11T09:00:00.000Z',
        kind: 'text',
        text: 'queued',
      },
      attempts: 0,
      nextAttemptAt: 0,
    });
    await database.put('media', {
      id: 'media-1',
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    });
    await database.put('read_state', { channelId: 1, lastReadSeq: 1 });
    await database.put('meta', { key: 'serverKey:1', value: 'secret' });
    await database.put('meta', { key: 'keyVersion', value: '1' });
    await database.put('meta', { key: 'accountId', value: '2' });
    await database.put('meta', { key: 'lastSeq', value: '1' });
  } finally {
    database.close();
  }
}

beforeEach(async () => {
  await deleteDatabase();
});

describe('clearLocalData', () => {
  it('empties every local store, including key cache metadata', async () => {
    await seedEveryStore();

    await clearLocalData();

    const database = await openBothyDb();
    try {
      for (const name of BOTHY_STORE_NAMES) {
        await expect(database.getAll(name)).resolves.toEqual([]);
      }
      expect([...database.objectStoreNames].sort()).toEqual(
        [...BOTHY_STORE_NAMES].sort(),
      );
    } finally {
      database.close();
    }
  });

  it('keeps the database and its schema usable after clearing', async () => {
    await seedEveryStore();

    await clearLocalData();

    const database = await openBothyDb();
    try {
      await database.put('channels', {
        id: 9,
        name: 'after-clear',
        topic: null,
        position: 0,
        archivedAt: null,
      });
      await expect(database.get('channels', 9)).resolves.toMatchObject({
        name: 'after-clear',
      });
    } finally {
      database.close();
    }
  });
});
