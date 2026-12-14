// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryOne, requireRow, runStatement } from './query';
import type { CreateSessionInput, SessionRow } from './types';

const SESSION_COLUMNS = `
  id,
  account_id AS accountId,
  created_at AS createdAt,
  expires_at AS expiresAt,
  last_seen_at AS lastSeenAt
`;

export async function createSession(
  db: D1Database,
  input: CreateSessionInput,
): Promise<SessionRow> {
  const row = await queryOne<SessionRow>(
    db,
    `INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING ${SESSION_COLUMNS}`,
    [
      input.id,
      input.accountId,
      input.createdAt,
      input.expiresAt,
      input.lastSeenAt,
    ],
  );

  return requireRow(row, 'createSession');
}

export async function getSession(
  db: D1Database,
  id: string,
): Promise<SessionRow | null> {
  return queryOne<SessionRow>(
    db,
    `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`,
    [id],
  );
}

export async function deleteSession(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const result = await runStatement(
    db,
    `DELETE FROM sessions WHERE id = ?`,
    [id],
  );
  return result.meta.changes > 0;
}

export async function deleteSessionsForAccount(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM sessions WHERE account_id = ?`,
    [accountId],
  );
  return result.meta.changes;
}

/** Drop every session for an account except the one supplied. */
export async function deleteOtherSessionsForAccount(
  db: D1Database,
  accountId: number,
  keepSessionId: string,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM sessions WHERE account_id = ? AND id <> ?`,
    [accountId, keepSessionId],
  );
  return result.meta.changes;
}

export async function touchSession(
  db: D1Database,
  id: string,
  lastSeenAt: string,
): Promise<boolean> {
  const result = await runStatement(
    db,
    `UPDATE sessions SET last_seen_at = ? WHERE id = ?`,
    [lastSeenAt, id],
  );
  return result.meta.changes > 0;
}
