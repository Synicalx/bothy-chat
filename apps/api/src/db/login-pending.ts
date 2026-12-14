// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryOne, requireRow, runStatement } from './query';
import type { CreateLoginPendingInput, LoginPendingRow } from './types';

const LOGIN_PENDING_COLUMNS = `
  id,
  account_id AS accountId,
  created_at AS createdAt,
  expires_at AS expiresAt,
  totp_attempts AS totpAttempts,
  used_at AS usedAt
`;

export async function createLoginPending(
  db: D1Database,
  input: CreateLoginPendingInput,
): Promise<LoginPendingRow> {
  const row = await queryOne<LoginPendingRow>(
    db,
    `INSERT INTO login_pending (id, account_id, created_at, expires_at)
     VALUES (?, ?, ?, ?)
     RETURNING ${LOGIN_PENDING_COLUMNS}`,
    [input.id, input.accountId, input.createdAt, input.expiresAt],
  );

  return requireRow(row, 'createLoginPending');
}

export async function getLoginPending(
  db: D1Database,
  id: string,
): Promise<LoginPendingRow | null> {
  return queryOne<LoginPendingRow>(
    db,
    `SELECT ${LOGIN_PENDING_COLUMNS} FROM login_pending WHERE id = ?`,
    [id],
  );
}

/**
 * Increment the TOTP attempt budget atomically. Returns the new attempt count,
 * or null when the pending login is already consumed.
 */
export async function incrementLoginPendingAttempts(
  db: D1Database,
  id: string,
): Promise<number | null> {
  const row = await queryOne<{ totpAttempts: number }>(
    db,
    `UPDATE login_pending SET totp_attempts = totp_attempts + 1
     WHERE id = ? AND used_at IS NULL
     RETURNING totp_attempts AS totpAttempts`,
    [id],
  );
  return row?.totpAttempts ?? null;
}

/**
 * Consume a pending login only if it is unused and unexpired.
 */
export async function consumeLoginPending(
  db: D1Database,
  id: string,
  usedAt: string,
): Promise<LoginPendingRow | null> {
  return queryOne<LoginPendingRow>(
    db,
    `UPDATE login_pending SET used_at = ?
     WHERE id = ? AND used_at IS NULL AND expires_at > ?
     RETURNING ${LOGIN_PENDING_COLUMNS}`,
    [usedAt, id, usedAt],
  );
}

export async function deleteExpiredLoginPending(
  db: D1Database,
  now: string,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM login_pending WHERE expires_at <= ?`,
    [now],
  );
  return result.meta.changes;
}
