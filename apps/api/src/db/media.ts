// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  MEDIA_RETENTION_BATCH_SIZE,
  MEDIA_RETENTION_DAYS,
} from '@bothy/shared/config';

import { queryAll, queryOne, requireRow } from './query';
import type { CreateMediaInput, MediaRow } from './types';

const MEDIA_COLUMNS = `
  id,
  account_id AS accountId,
  kind,
  bytes,
  created_at AS createdAt,
  deleted_at AS deletedAt
`;

const DAY_MS = 24 * 60 * 60 * 1_000;

/** R2 object key for a media row. Shared by upload, download, and retention. */
export function mediaObjectKey(id: string): string {
  return `media/${id}`;
}

export function mediaRetentionCutoff(now: Date): string {
  return new Date(now.getTime() - MEDIA_RETENTION_DAYS * DAY_MS).toISOString();
}

export async function insertMedia(
  db: D1Database,
  input: CreateMediaInput,
): Promise<MediaRow> {
  const row = await queryOne<MediaRow>(
    db,
    `INSERT INTO media (id, account_id, kind, bytes, created_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING ${MEDIA_COLUMNS}`,
    [input.id, input.accountId, input.kind, input.bytes, input.createdAt],
  );

  return requireRow(row, 'insertMedia');
}

export async function getMedia(
  db: D1Database,
  id: string,
): Promise<MediaRow | null> {
  return queryOne<MediaRow>(
    db,
    `SELECT ${MEDIA_COLUMNS} FROM media WHERE id = ?`,
    [id],
  );
}

/**
 * Mark a media row purged. Returns null when it was already marked deleted, so
 * concurrent retention passes do not both delete the same R2 object.
 */
export async function markMediaDeleted(
  db: D1Database,
  id: string,
  deletedAt: string,
): Promise<MediaRow | null> {
  return queryOne<MediaRow>(
    db,
    `UPDATE media SET deleted_at = ?
     WHERE id = ? AND deleted_at IS NULL
     RETURNING ${MEDIA_COLUMNS}`,
    [deletedAt, id],
  );
}

/**
 * Media old enough for retention. Avatars are never purged and already-deleted
 * rows are skipped. The caller batches the R2 deletes, so a limit is applied.
 */
export async function listExpiredMedia(
  db: D1Database,
  now: Date,
  limit: number = MEDIA_RETENTION_BATCH_SIZE,
): Promise<MediaRow[]> {
  return queryAll<MediaRow>(
    db,
    `SELECT ${MEDIA_COLUMNS} FROM media
     WHERE created_at < ? AND deleted_at IS NULL AND kind != 'avatar'
     ORDER BY created_at ASC
     LIMIT ?`,
    [mediaRetentionCutoff(now), limit],
  );
}
