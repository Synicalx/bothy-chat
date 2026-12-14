// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryAll, queryOne, requireRow } from './query';
import type {
  ChannelRow,
  CreateChannelInput,
  ListChannelsOptions,
  UpdateChannelInput,
} from './types';

const CHANNEL_COLUMNS = `
  id,
  name,
  topic,
  position,
  created_by AS createdBy,
  created_at AS createdAt,
  updated_at AS updatedAt,
  archived_at AS archivedAt
`;

export async function getChannelById(
  db: D1Database,
  id: number,
): Promise<ChannelRow | null> {
  return queryOne<ChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM channels WHERE id = ?`,
    [id],
  );
}

export async function getChannelByName(
  db: D1Database,
  name: string,
): Promise<ChannelRow | null> {
  return queryOne<ChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM channels WHERE name = ?`,
    [name],
  );
}

/**
 * Next stable sidebar position. The seed starts at 1, so an empty table yields
 * 1 and a populated one yields the current maximum plus one.
 */
export async function getNextChannelPosition(
  db: D1Database,
): Promise<number> {
  const row = await queryOne<{ position: number }>(
    db,
    `SELECT COALESCE(MAX(position), 0) + 1 AS position FROM channels`,
  );
  return row?.position ?? 1;
}

/**
 * Active channels sort by position. Archived channels remain readable but sort
 * last when the caller asks for them. No default limit is applied: the channel
 * list is small and the caller decides whether to page it.
 */
export async function listChannels(
  db: D1Database,
  options: ListChannelsOptions = {},
): Promise<ChannelRow[]> {
  if (options.includeArchived === true) {
    if (options.limit !== undefined) {
      return queryAll<ChannelRow>(
        db,
        `SELECT ${CHANNEL_COLUMNS} FROM channels
         ORDER BY (archived_at IS NOT NULL) ASC, position ASC, id ASC
         LIMIT ?`,
        [options.limit],
      );
    }

    return queryAll<ChannelRow>(
      db,
      `SELECT ${CHANNEL_COLUMNS} FROM channels
       ORDER BY (archived_at IS NOT NULL) ASC, position ASC, id ASC`,
    );
  }

  if (options.limit !== undefined) {
    return queryAll<ChannelRow>(
      db,
      `SELECT ${CHANNEL_COLUMNS} FROM channels
       WHERE archived_at IS NULL
       ORDER BY position ASC, id ASC
       LIMIT ?`,
      [options.limit],
    );
  }

  return queryAll<ChannelRow>(
    db,
    `SELECT ${CHANNEL_COLUMNS} FROM channels
     WHERE archived_at IS NULL
     ORDER BY position ASC, id ASC`,
  );
}

export async function createChannel(
  db: D1Database,
  input: CreateChannelInput,
): Promise<ChannelRow> {
  const row = await queryOne<ChannelRow>(
    db,
    `INSERT INTO channels (name, topic, position, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING ${CHANNEL_COLUMNS}`,
    [
      input.name,
      input.topic ?? null,
      input.position,
      input.createdBy,
      input.createdAt,
      input.updatedAt,
    ],
  );

  return requireRow(row, 'createChannel');
}

/**
 * Partial update. Omitted fields are left untouched; an explicit `topic: null`
 * clears the topic. The CASE flags make that distinction without building SQL
 * from caller input. Archive state is written the same way so a patch updates
 * `updated_at` once.
 */
export async function updateChannel(
  db: D1Database,
  id: number,
  input: UpdateChannelInput,
): Promise<ChannelRow | null> {
  const hasName = input.name === undefined ? 0 : 1;
  const hasTopic = input.topic === undefined ? 0 : 1;
  const hasPosition = input.position === undefined ? 0 : 1;
  const hasArchived = input.archivedAt === undefined ? 0 : 1;

  return queryOne<ChannelRow>(
    db,
    `UPDATE channels SET
       name = CASE WHEN ? = 1 THEN ? ELSE name END,
       topic = CASE WHEN ? = 1 THEN ? ELSE topic END,
       position = CASE WHEN ? = 1 THEN ? ELSE position END,
       archived_at = CASE WHEN ? = 1 THEN ? ELSE archived_at END,
       updated_at = ?
     WHERE id = ?
     RETURNING ${CHANNEL_COLUMNS}`,
    [
      hasName,
      input.name ?? null,
      hasTopic,
      input.topic ?? null,
      hasPosition,
      input.position ?? null,
      hasArchived,
      input.archivedAt ?? null,
      input.updatedAt,
      id,
    ],
  );
}

export async function archiveChannel(
  db: D1Database,
  id: number,
  archivedAt: string,
  updatedAt: string = archivedAt,
): Promise<ChannelRow | null> {
  return queryOne<ChannelRow>(
    db,
    `UPDATE channels SET archived_at = ?, updated_at = ?
     WHERE id = ?
     RETURNING ${CHANNEL_COLUMNS}`,
    [archivedAt, updatedAt, id],
  );
}
