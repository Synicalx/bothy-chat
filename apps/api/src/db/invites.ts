// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { PAGE_SIZE } from '@bothy/shared/config';

import { queryAll, queryOne, requireRow } from './query';
import type { CreateInviteInput, InviteRow, ListInvitesOptions } from './types';

const INVITE_COLUMNS = `
  id,
  code_hash AS codeHash,
  created_by AS createdBy,
  created_at AS createdAt,
  expires_at AS expiresAt,
  used_by AS usedBy,
  used_at AS usedAt,
  revoked_at AS revokedAt
`;

export async function getInviteById(
  db: D1Database,
  id: string,
): Promise<InviteRow | null> {
  return queryOne<InviteRow>(
    db,
    `SELECT ${INVITE_COLUMNS} FROM invites WHERE id = ?`,
    [id],
  );
}

export async function getInviteByCodeHash(
  db: D1Database,
  codeHash: string,
): Promise<InviteRow | null> {
  return queryOne<InviteRow>(
    db,
    `SELECT ${INVITE_COLUMNS} FROM invites WHERE code_hash = ?`,
    [codeHash],
  );
}

export async function createInvite(
  db: D1Database,
  input: CreateInviteInput,
): Promise<InviteRow> {
  const row = await queryOne<InviteRow>(
    db,
    `INSERT INTO invites (id, code_hash, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING ${INVITE_COLUMNS}`,
    [
      input.id,
      input.codeHash,
      input.createdBy,
      input.createdAt,
      input.expiresAt,
    ],
  );

  return requireRow(row, 'createInvite');
}

/**
 * Redeem an invite only if it is still unused and not revoked. Returns null
 * when another request already claimed it.
 */
export async function markInviteUsed(
  db: D1Database,
  id: string,
  usedBy: number,
  usedAt: string,
): Promise<InviteRow | null> {
  return queryOne<InviteRow>(
    db,
    `UPDATE invites SET used_by = ?, used_at = ?
     WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL
     RETURNING ${INVITE_COLUMNS}`,
    [usedBy, usedAt, id],
  );
}

export async function revokeInvite(
  db: D1Database,
  id: string,
  revokedAt: string,
): Promise<InviteRow | null> {
  return queryOne<InviteRow>(
    db,
    `UPDATE invites SET revoked_at = ?
     WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL
     RETURNING ${INVITE_COLUMNS}`,
    [revokedAt, id],
  );
}

export async function listInvites(
  db: D1Database,
  options: ListInvitesOptions = {},
): Promise<InviteRow[]> {
  return queryAll<InviteRow>(
    db,
    `SELECT ${INVITE_COLUMNS} FROM invites
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [options.limit ?? PAGE_SIZE],
  );
}

/** True when at least one unused, unrevoked, unexpired invite exists. */
export async function hasActiveInvites(
  db: D1Database,
  now: string,
): Promise<boolean> {
  const row = await queryOne<{ present: number }>(
    db,
    `SELECT 1 AS present FROM invites
     WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     LIMIT 1`,
    [now],
  );
  return row !== null;
}

/** Unused, unrevoked, unexpired invites, newest first. */
export async function listActiveInvites(
  db: D1Database,
  now: string,
  limit: number = PAGE_SIZE,
): Promise<InviteRow[]> {
  return queryAll<InviteRow>(
    db,
    `SELECT ${INVITE_COLUMNS} FROM invites
     WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [now, limit],
  );
}
