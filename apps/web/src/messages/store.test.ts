// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import type { ChannelSummary } from '@bothy/shared';

import type { MemberSummary } from '../api/schemas';
import { BOTHY_DB_NAME, openBothyDb, type StoredMessage } from '../db/idb';
import {
  getCachedChannels,
  getCachedConfigVersion,
  getCachedMembers,
  getLastChannelId,
  getLastSeq,
  getMaxSeq,
  getMessagesForChannel,
  getUnreadCounts,
  markChannelRead,
  putMessages,
  setCachedChannels,
  setCachedConfigVersion,
  setCachedMembers,
  setLastChannelId,
  setLastSeq,
} from './store';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

function message(
  seq: number,
  channelId: number,
  overrides: Partial<StoredMessage> = {},
): StoredMessage {
  return {
    seq,
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    channelId,
    senderId: 1,
    keyVersion: 1,
    sentAt: '2026-12-11T09:00:00.000Z',
    kind: 'text',
    text: `message ${seq}`,
    media: null,
    gif: null,
    status: 'sent',
    ...overrides,
  };
}

const channels: ChannelSummary[] = [
  { id: 2, name: 'random', topic: null, position: 1, archivedAt: null },
  {
    id: 1,
    name: 'general',
    topic: 'Anything goes',
    position: 0,
    archivedAt: null,
  },
  {
    id: 3,
    name: 'old',
    topic: null,
    position: 2,
    archivedAt: '2026-12-11T09:00:00Z',
  },
];

const members: MemberSummary[] = [
  { id: 1, username: 'alex', role: 'admin', avatarMediaId: null, status: 'active' },
  {
    id: 2,
    username: 'sam',
    role: 'member',
    avatarMediaId: 'avatar-id',
    status: 'disabled',
  },
];

beforeEach(async () => {
  await deleteDatabase();
});

describe('channel and member cache', () => {
  it('round trips channels sorted by position', async () => {
    await setCachedChannels(channels);

    const stored = await getCachedChannels();
    expect(stored.map((channel) => channel.name)).toEqual([
      'general',
      'random',
      'old',
    ]);
    expect(stored[0]).toEqual({
      id: 1,
      name: 'general',
      topic: 'Anything goes',
      position: 0,
      archivedAt: null,
    });
  });

  it('replaces the mirror rather than merging', async () => {
    await setCachedChannels(channels);
    await setCachedChannels([channels[0] as ChannelSummary]);

    await expect(getCachedChannels()).resolves.toHaveLength(1);
  });

  it('round trips members including disabled accounts', async () => {
    await setCachedMembers(members);

    const stored = await getCachedMembers();
    expect(stored.map((member) => member.username)).toEqual(['alex', 'sam']);
    expect(stored[1]?.status).toBe('disabled');
    expect(stored[1]?.avatarMediaId).toBe('avatar-id');
  });

  it('ignores a malformed cached row', async () => {
    const database = await openBothyDb();
    try {
      await database.put('channels', {
        id: 9,
        name: 'broken',
      } as unknown as ChannelSummary);
    } finally {
      database.close();
    }

    await expect(getCachedChannels()).resolves.toEqual([]);
  });
});

describe('message store', () => {
  it('returns one channel oldest first', async () => {
    await putMessages([
      message(5, 2),
      message(1, 1),
      message(3, 1),
      message(2, 2),
    ]);

    const general = await getMessagesForChannel(1);
    expect(general.map((row) => row.seq)).toEqual([1, 3]);
    expect(general[0]?.channelId).toBe(1);

    const random = await getMessagesForChannel(2);
    expect(random.map((row) => row.seq)).toEqual([2, 5]);
    await expect(getMessagesForChannel(99)).resolves.toEqual([]);
  });

  it('is idempotent on seq', async () => {
    await putMessages([message(1, 1, { text: 'first' })]);
    await putMessages([message(1, 1, { text: 'overwritten' })]);

    const stored = await getMessagesForChannel(1);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.text).toBe('overwritten');
  });

  it('reads the highest valid seq and ignores malformed rows', async () => {
    await putMessages([message(4, 1), message(7, 2)]);

    const database = await openBothyDb();
    try {
      await database.put('messages', {
        seq: 99,
        id: 42,
      } as unknown as StoredMessage);
    } finally {
      database.close();
    }

    await expect(getMaxSeq()).resolves.toBe(7);
  });

  it('stores a decrypt-failed placeholder without counting it as readable', async () => {
    await putMessages([message(1, 1, { decryptFailed: true, text: '' })]);

    const stored = await getMessagesForChannel(1);
    expect(stored[0]?.decryptFailed).toBe(true);
  });

  it('reads a pre-GIF row with gif normalized to null', async () => {
    const database = await openBothyDb();
    try {
      await database.put('messages', {
        seq: 1,
        id: '00000000-0000-4000-8000-000000000001',
        channelId: 1,
        senderId: 1,
        keyVersion: 1,
        sentAt: '2026-12-11T09:00:00.000Z',
        kind: 'text',
        text: 'old row',
        media: null,
        status: 'sent',
      } as unknown as StoredMessage);
    } finally {
      database.close();
    }

    const stored = await getMessagesForChannel(1);
    expect(stored[0]?.gif).toBeNull();
  });

  it('persists the sync cursor, config version, and last channel', async () => {
    await expect(getLastSeq()).resolves.toBe(0);
    await expect(getCachedConfigVersion()).resolves.toBeNull();
    await expect(getLastChannelId()).resolves.toBeNull();

    await setLastSeq(42);
    await setCachedConfigVersion(7);
    await setLastChannelId(3);

    await expect(getLastSeq()).resolves.toBe(42);
    await expect(getCachedConfigVersion()).resolves.toBe(7);
    await expect(getLastChannelId()).resolves.toBe(3);
  });

  it('rejects invalid cursor writes', async () => {
    await expect(setLastSeq(-1)).rejects.toBeInstanceOf(RangeError);
    await expect(setLastChannelId(0)).rejects.toBeInstanceOf(RangeError);
  });
});

describe('unread counts', () => {
  it('counts messages after lastReadSeq per channel', async () => {
    await putMessages([
      message(1, 1),
      message(2, 1),
      message(3, 1),
      message(4, 2),
      message(5, 2),
    ]);

    const database = await openBothyDb();
    try {
      await database.put('read_state', { channelId: 1, lastReadSeq: 1 });
    } finally {
      database.close();
    }

    const counts = await getUnreadCounts();
    expect(counts.get(1)).toBe(2);
    expect(counts.get(2)).toBe(2);
  });

  it('treats a channel with no read state as fully unread', async () => {
    await putMessages([message(1, 1), message(2, 1)]);

    const counts = await getUnreadCounts();
    expect(counts.get(1)).toBe(2);
  });

  it('clears one channel on markChannelRead and leaves the others alone', async () => {
    await putMessages([
      message(1, 1),
      message(2, 1),
      message(3, 2),
      message(4, 2),
    ]);

    await markChannelRead(1);

    const counts = await getUnreadCounts();
    expect(counts.get(1)).toBe(0);
    expect(counts.get(2)).toBe(2);

    const database = await openBothyDb();
    try {
      await expect(database.get('read_state', 1)).resolves.toEqual({
        channelId: 1,
        lastReadSeq: 2,
      });
    } finally {
      database.close();
    }
  });

  it('marks an empty channel read at seq 0', async () => {
    await markChannelRead(9);

    const database = await openBothyDb();
    try {
      await expect(database.get('read_state', 9)).resolves.toEqual({
        channelId: 9,
        lastReadSeq: 0,
      });
    } finally {
      database.close();
    }
  });

  it('rejects an invalid channel id', async () => {
    await expect(markChannelRead(0)).rejects.toBeInstanceOf(RangeError);
  });
});
