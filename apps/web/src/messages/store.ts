// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ChannelSummary } from '@bothy/shared';

import type { MemberSummary } from '../api/schemas';
import {
  openBothyDb,
  type StoredChannel,
  type StoredMember,
  type StoredMessage,
  type StoredReadState,
} from '../db/idb';

/**
 * Local mirror of the server channels, members, messages, read state, and the
 * small sync cursor values in `meta`.
 *
 * Everything here is local-only and plaintext. It is never sent to the server.
 * Values read back from IndexedDB are shape-checked: a malformed or outdated
 * row is skipped rather than allowed to crash the sync loop or a render.
 */

const LAST_SEQ_META_KEY = 'lastSeq';
const CONFIG_VERSION_META_KEY = 'configVersion';
const LAST_CHANNEL_ID_META_KEY = 'lastChannelId';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isOptionalRecord(value: unknown): boolean {
  return value === undefined || value === null || isRecord(value);
}

function toStoredChannel(value: unknown): StoredChannel | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !isSafePositive(value.id) ||
    typeof value.name !== 'string' ||
    !isNullableString(value.topic) ||
    !isSafeNonNegative(value.position) ||
    !isNullableString(value.archivedAt)
  ) {
    return null;
  }
  return value as unknown as StoredChannel;
}

function toStoredMember(value: unknown): StoredMember | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !isSafePositive(value.id) ||
    typeof value.username !== 'string' ||
    (value.role !== 'admin' && value.role !== 'member') ||
    !isNullableString(value.avatarMediaId) ||
    (value.status !== 'active' && value.status !== 'disabled')
  ) {
    return null;
  }
  return value as unknown as StoredMember;
}

function toStoredMessage(value: unknown): StoredMessage | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !isSafePositive(value.seq) ||
    typeof value.id !== 'string' ||
    !isSafePositive(value.channelId) ||
    !isSafePositive(value.senderId) ||
    !isSafePositive(value.keyVersion) ||
    typeof value.sentAt !== 'string' ||
    (value.kind !== 'text' && value.kind !== 'media' && value.kind !== 'gif') ||
    !isNullableString(value.text) ||
    !(value.media === null || isRecord(value.media)) ||
    !isOptionalRecord(value.gif) ||
    (value.status !== 'sent' && value.status !== 'pending') ||
    (value.decryptFailed !== undefined && typeof value.decryptFailed !== 'boolean')
  ) {
    return null;
  }
  return {
    ...(value as unknown as StoredMessage),
    // Rows written before the GIF field existed must read back as `null`, not
    // `undefined`, so timeline predicates can rely on the declared type.
    media: (value.media ?? null) as StoredMessage['media'],
    gif: (value.gif ?? null) as StoredMessage['gif'],
  };
}

function toReadState(value: unknown): StoredReadState | null {
  if (!isRecord(value)) {
    return null;
  }
  if (!isSafePositive(value.channelId) || !isSafeNonNegative(value.lastReadSeq)) {
    return null;
  }
  return { channelId: value.channelId, lastReadSeq: value.lastReadSeq };
}

function compareChannels(left: StoredChannel, right: StoredChannel): number {
  if (left.position !== right.position) {
    return left.position - right.position;
  }
  return left.id - right.id;
}

function messagesRange(channelId: number): IDBKeyRange {
  return IDBKeyRange.bound(
    [channelId, 0],
    [channelId, Number.MAX_SAFE_INTEGER],
  );
}

async function readMetaNumber(key: string, fallback: number): Promise<number> {
  const database = await openBothyDb();
  try {
    const entry = await database.get('meta', key);
    const value = entry === undefined ? Number.NaN : Number(entry.value);
    return isSafeNonNegative(value) ? value : fallback;
  } finally {
    database.close();
  }
}

async function writeMetaNumber(key: string, value: number): Promise<void> {
  if (!isSafeNonNegative(value)) {
    throw new RangeError('Invalid meta value');
  }

  const database = await openBothyDb();
  try {
    await database.put('meta', { key, value: String(value) });
  } finally {
    database.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Channels and members                                                       */
/* -------------------------------------------------------------------------- */

export async function getCachedChannels(): Promise<StoredChannel[]> {
  const database = await openBothyDb();
  try {
    const rows = await database.getAll('channels');
    return rows
      .map(toStoredChannel)
      .filter((row): row is StoredChannel => row !== null)
      .sort(compareChannels);
  } finally {
    database.close();
  }
}

/** Replaces the local mirror so renames, archives, and deletions cannot linger. */
export async function setCachedChannels(
  channels: readonly ChannelSummary[],
): Promise<void> {
  const database = await openBothyDb();
  try {
    const transaction = database.transaction('channels', 'readwrite');
    const store = transaction.objectStore('channels');
    await store.clear();
    await Promise.all(
      channels.map((channel) =>
        store.put({
          id: channel.id,
          name: channel.name,
          topic: channel.topic,
          position: channel.position,
          archivedAt: channel.archivedAt,
        }),
      ),
    );
    await transaction.done;
  } finally {
    database.close();
  }
}

export async function getCachedMembers(): Promise<StoredMember[]> {
  const database = await openBothyDb();
  try {
    const rows = await database.getAll('members');
    return rows
      .map(toStoredMember)
      .filter((row): row is StoredMember => row !== null)
      .sort((left, right) => left.username.localeCompare(right.username));
  } finally {
    database.close();
  }
}

export async function setCachedMembers(
  members: readonly MemberSummary[],
): Promise<void> {
  const database = await openBothyDb();
  try {
    const transaction = database.transaction('members', 'readwrite');
    const store = transaction.objectStore('members');
    await store.clear();
    await Promise.all(
      members.map((member) =>
        store.put({
          id: member.id,
          username: member.username,
          role: member.role,
          avatarMediaId: member.avatarMediaId,
          status: member.status,
        }),
      ),
    );
    await transaction.done;
  } finally {
    database.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                   */
/* -------------------------------------------------------------------------- */

/** Writes one or more messages. The `seq` key makes this idempotent. */
export async function putMessages(
  messages: readonly StoredMessage[],
): Promise<void> {
  if (messages.length === 0) {
    return;
  }

  const database = await openBothyDb();
  try {
    const transaction = database.transaction('messages', 'readwrite');
    const store = transaction.objectStore('messages');
    await Promise.all(messages.map((message) => store.put(message)));
    await transaction.done;
  } finally {
    database.close();
  }
}

/** History for one channel, oldest first, read from the `byChannel` index. */
export async function getMessagesForChannel(
  channelId: number,
): Promise<StoredMessage[]> {
  if (!isSafePositive(channelId)) {
    return [];
  }

  const database = await openBothyDb();
  try {
    const rows = await database.getAllFromIndex(
      'messages',
      'byChannel',
      messagesRange(channelId),
    );
    return rows
      .map(toStoredMessage)
      .filter((row): row is StoredMessage => row !== null)
      .sort((left, right) => left.seq - right.seq);
  } finally {
    database.close();
  }
}

/** Highest valid message `seq`, or 0 when the cache is empty. */
export async function getMaxSeq(): Promise<number> {
  const database = await openBothyDb();
  try {
    const transaction = database.transaction('messages');
    try {
      let cursor = await transaction.store.openCursor(null, 'prev');
      while (cursor !== null) {
        const message = toStoredMessage(cursor.value);
        if (message !== null) {
          return message.seq;
        }
        cursor = await cursor.continue();
      }
      return 0;
    } finally {
      await transaction.done;
    }
  } finally {
    database.close();
  }
}

/**
 * Raw unread counts: every message whose `seq` is greater than the channel's
 * `lastReadSeq`. Channels with history but nothing unread are present with 0.
 * The UI clears a channel by calling `markChannelRead` when it opens it.
 */
export async function getUnreadCounts(): Promise<Map<number, number>> {
  const database = await openBothyDb();
  try {
    const readStates = await database.getAll('read_state');
    const lastRead = new Map<number, number>();
    for (const row of readStates) {
      const state = toReadState(row);
      if (state !== null) {
        lastRead.set(state.channelId, state.lastReadSeq);
      }
    }

    const counts = new Map<number, number>();
    const transaction = database.transaction('messages');
    try {
      let cursor = await transaction.store.openCursor();
      while (cursor !== null) {
        const message = toStoredMessage(cursor.value);
        if (message !== null) {
          const readThrough = lastRead.get(message.channelId) ?? 0;
          const current = counts.get(message.channelId) ?? 0;
          counts.set(
            message.channelId,
            message.seq > readThrough ? current + 1 : current,
          );
        }
        cursor = await cursor.continue();
      }
    } finally {
      await transaction.done;
    }
    return counts;
  } finally {
    database.close();
  }
}

/** Marks every message currently in a channel as read. */
export async function markChannelRead(channelId: number): Promise<void> {
  if (!isSafePositive(channelId)) {
    throw new RangeError('Invalid channel id');
  }

  const database = await openBothyDb();
  try {
    const transaction = database.transaction(
      ['messages', 'read_state'],
      'readwrite',
    );
    try {
      let cursor = await transaction
        .objectStore('messages')
        .index('byChannel')
        .openCursor(messagesRange(channelId), 'prev');

      let lastReadSeq = 0;
      while (cursor !== null) {
        const message = toStoredMessage(cursor.value);
        if (message !== null && message.channelId === channelId) {
          lastReadSeq = message.seq;
          break;
        }
        cursor = await cursor.continue();
      }

      await transaction
        .objectStore('read_state')
        .put({ channelId, lastReadSeq });
    } finally {
      await transaction.done;
    }
  } finally {
    database.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Sync cursor and last channel                                               */
/* -------------------------------------------------------------------------- */

export function getLastSeq(): Promise<number> {
  return readMetaNumber(LAST_SEQ_META_KEY, 0);
}

export async function setLastSeq(seq: number): Promise<void> {
  await writeMetaNumber(LAST_SEQ_META_KEY, seq);
}

/** The config version whose channel/member mirror is cached, or null. */
export async function getCachedConfigVersion(): Promise<number | null> {
  const database = await openBothyDb();
  try {
    const entry = await database.get('meta', CONFIG_VERSION_META_KEY);
    if (entry === undefined) {
      return null;
    }
    const value = Number(entry.value);
    return isSafeNonNegative(value) ? value : null;
  } finally {
    database.close();
  }
}

export async function setCachedConfigVersion(version: number): Promise<void> {
  await writeMetaNumber(CONFIG_VERSION_META_KEY, version);
}

export async function getLastChannelId(): Promise<number | null> {
  const value = await readMetaNumber(LAST_CHANNEL_ID_META_KEY, 0);
  return isSafePositive(value) ? value : null;
}

export async function setLastChannelId(channelId: number): Promise<void> {
  if (!isSafePositive(channelId)) {
    throw new RangeError('Invalid channel id');
  }
  await writeMetaNumber(LAST_CHANNEL_ID_META_KEY, channelId);
}
