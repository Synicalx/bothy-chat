// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryOne, requireRow, runStatement } from './query';
import type { CreatePasswordResetInput, PasswordResetRow } from './types';

const PASSWORD_RESET_COLUMNS = `
  id,
  account_id AS accountId,
  created_by AS createdBy,
  created_at AS createdAt,
  expires_at AS expiresAt,
  used_at AS usedAt
`;

export async function createPasswordReset(
  db: D1Database,
  input: CreatePasswordResetInput,
): Promise<PasswordResetRow> {
  const row = await queryOne<PasswordResetRow>(
    db,
    `INSERT INTO password_resets (id, account_id, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING ${PASSWORD_RESET_COLUMNS}`,
    [
      input.id,
      input.accountId,
      input.createdBy,
      input.createdAt,
      input.expiresAt,
    ],
  );

  return requireRow(row, 'createPasswordReset');
}

export async function getPasswordReset(
  db: D1Database,
  id: string,
): Promise<PasswordResetRow | null> {
  return queryOne<PasswordResetRow>(
    db,
    `SELECT ${PASSWORD_RESET_COLUMNS} FROM password_resets WHERE id = ?`,
    [id],
  );
}

/**
 * Mark a reset token used only if it is unused and unexpired.
 */
export async function markPasswordResetUsed(
  db: D1Database,
  id: string,
  usedAt: string,
): Promise<PasswordResetRow | null> {
  return queryOne<PasswordResetRow>(
    db,
    `UPDATE password_resets SET used_at = ?
     WHERE id = ? AND used_at IS NULL AND expires_at > ?
     RETURNING ${PASSWORD_RESET_COLUMNS}`,
    [usedAt, id, usedAt],
  );
}

/** Remove every reset row for an account, used or not. */
export async function deletePasswordResetsForAccount(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM password_resets WHERE account_id = ?`,
    [accountId],
  );
  return result.meta.changes;
}

/**
 * Remove only unused resets for an account, so a new reset can be issued while
 * keeping the audit-friendly used rows.
 */
export async function deleteUnusedPasswordResetsForAccount(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM password_resets WHERE account_id = ? AND used_at IS NULL`,
    [accountId],
  );
  return result.meta.changes;
}

export async function deleteExpiredPasswordResets(
  db: D1Database,
  now: string,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM password_resets WHERE expires_at <= ?`,
    [now],
  );
  return result.meta.changes;
}
