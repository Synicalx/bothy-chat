// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  AUDIT_ENTRIES_DEFAULT,
  AUDIT_ENTRIES_MAX,
} from '@bothy/shared/config';

import { queryAll, queryOne, requireRow, runStatement } from './query';
import type {
  AdminAuditRow,
  ListAdminAuditOptions,
  WriteAdminAuditInput,
} from './types';

const ADMIN_AUDIT_COLUMNS = `
  id,
  account_id AS accountId,
  action,
  target,
  ip,
  created_at AS createdAt
`;

export async function writeAdminAudit(
  db: D1Database,
  input: WriteAdminAuditInput,
): Promise<AdminAuditRow> {
  const row = await queryOne<AdminAuditRow>(
    db,
    `INSERT INTO admin_audit (account_id, action, target, ip, created_at)
     VALUES (?, ?, ?, ?, ?)
     RETURNING ${ADMIN_AUDIT_COLUMNS}`,
    [
      input.accountId,
      input.action,
      input.target ?? null,
      input.ip ?? null,
      input.createdAt,
    ],
  );

  return requireRow(row, 'writeAdminAudit');
}

/** Remove audit rows older than the retention cutoff. */
export async function deleteAdminAuditBefore(
  db: D1Database,
  cutoff: string,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM admin_audit WHERE created_at < ?`,
    [cutoff],
  );
  return result.meta.changes;
}

export async function listAdminAudit(
  db: D1Database,
  options: ListAdminAuditOptions = {},
): Promise<AdminAuditRow[]> {
  const limit = Math.min(
    Math.max(options.limit ?? AUDIT_ENTRIES_DEFAULT, 0),
    AUDIT_ENTRIES_MAX,
  );

  if (options.beforeId !== undefined) {
    return queryAll<AdminAuditRow>(
      db,
      `SELECT ${ADMIN_AUDIT_COLUMNS} FROM admin_audit
       WHERE id < ?
       ORDER BY id DESC
       LIMIT ?`,
      [options.beforeId, limit],
    );
  }

  return queryAll<AdminAuditRow>(
    db,
    `SELECT ${ADMIN_AUDIT_COLUMNS} FROM admin_audit
     ORDER BY id DESC
     LIMIT ?`,
    [limit],
  );
}
