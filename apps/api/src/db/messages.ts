// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { PAGE_SIZE } from '@bothy/shared/config';

import { queryAll, queryOne, requireRow } from './query';
import type { CreateMessageInput, ListMessagesOptions, MessageRow } from './types';

const MESSAGE_COLUMNS = `
  seq,
  id,
  channel_id AS channelId,
  sender_id AS senderId,
  key_version AS keyVersion,
  ciphertext,
  created_at AS createdAt
`;

export async function getMessageById(
  db: D1Database,
  id: string,
): Promise<MessageRow | null> {
  return queryOne<MessageRow>(
    db,
    `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`,
    [id],
  );
}

export async function getMessageBySeq(
  db: D1Database,
  seq: number,
): Promise<MessageRow | null> {
  return queryOne<MessageRow>(
    db,
    `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE seq = ?`,
    [seq],
  );
}

/**
 * The global `seq` cursor drives sync. Channel history is the same query with a
 * channel filter, so one cursor covers every channel.
 */
export async function listMessagesSince(
  db: D1Database,
  afterSeq: number,
  options: ListMessagesOptions = {},
): Promise<MessageRow[]> {
  const limit = options.limit ?? PAGE_SIZE;

  if (options.channelId !== undefined) {
    return queryAll<MessageRow>(
      db,
      `SELECT ${MESSAGE_COLUMNS} FROM messages
       WHERE seq > ? AND channel_id = ?
       ORDER BY seq ASC
       LIMIT ?`,
      [afterSeq, options.channelId, limit],
    );
  }

  return queryAll<MessageRow>(
    db,
    `SELECT ${MESSAGE_COLUMNS} FROM messages
     WHERE seq > ?
     ORDER BY seq ASC
     LIMIT ?`,
    [afterSeq, limit],
  );
}

export async function insertMessage(
  db: D1Database,
  input: CreateMessageInput,
): Promise<MessageRow> {
  const row = await queryOne<MessageRow>(
    db,
    `INSERT INTO messages (id, channel_id, sender_id, key_version, ciphertext, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING ${MESSAGE_COLUMNS}`,
    [
      input.id,
      input.channelId,
      input.senderId,
      input.keyVersion,
      input.ciphertext,
      input.createdAt,
    ],
  );

  return requireRow(row, 'insertMessage');
}
