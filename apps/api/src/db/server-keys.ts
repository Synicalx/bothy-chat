// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryAll, queryOne, requireRow, runStatement } from './query';
import { getSetting, SETTING_KEYS, setSetting } from './settings';
import type {
  AccountKeyTarget,
  AccountServerKeyGap,
  ActiveAccountSealVersion,
  ActiveKeyMember,
  CreateServerKeyInput,
  GrantServerKeysResult,
  RotateServerKeyVersionInput,
  RotateServerKeysBatchInput,
  ServerKeyRow,
  ServerKeyVersionRow,
} from './types';

const SERVER_KEY_COLUMNS = `
  account_id AS accountId,
  key_version AS keyVersion,
  sealed_key AS sealedKey,
  created_at AS createdAt
`;

function parseServerKeyVersion(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error('Invalid stored server key version');
  }
  return parsed;
}

export async function getServerKey(
  db: D1Database,
  accountId: number,
  keyVersion: number,
): Promise<ServerKeyRow | null> {
  return queryOne<ServerKeyRow>(
    db,
    `SELECT ${SERVER_KEY_COLUMNS} FROM server_keys
     WHERE account_id = ? AND key_version = ?`,
    [accountId, keyVersion],
  );
}

export async function listServerKeysForAccount(
  db: D1Database,
  accountId: number,
): Promise<ServerKeyRow[]> {
  return queryAll<ServerKeyRow>(
    db,
    `SELECT ${SERVER_KEY_COLUMNS} FROM server_keys
     WHERE account_id = ?
     ORDER BY key_version ASC`,
    [accountId],
  );
}

export async function getServerKeyVersion(db: D1Database): Promise<number> {
  const value = await getSetting(db, SETTING_KEYS.serverKeyVersion);
  return value === null ? 0 : parseServerKeyVersion(value);
}

export async function setServerKeyVersion(
  db: D1Database,
  keyVersion: number,
): Promise<void> {
  await setSetting(db, SETTING_KEYS.serverKeyVersion, String(keyVersion));
}

/**
 * Compare-and-swap the current server key version. Exactly one concurrent
 * rotation can move the stored value away from `expectedVersion`; every other
 * caller observes `false` and must refetch before retrying.
 */
export async function compareAndSwapServerKeyVersion(
  db: D1Database,
  expectedVersion: number,
  nextVersion: number,
): Promise<boolean> {
  const result = await runStatement(
    db,
    `UPDATE settings SET value = ?
     WHERE key = ? AND value = ?`,
    [String(nextVersion), SETTING_KEYS.serverKeyVersion, String(expectedVersion)],
  );
  return result.meta.changes === 1;
}

/**
 * Atomic rotation primitive: move the key version and the rotation state in one
 * batch. The first statement is the version CAS; the second inserts or updates
 * the rotation state only when the version now equals `nextVersion`. If the CAS
 * loses, the state row is left untouched and the caller must refetch.
 */
export async function rotateServerKeyVersion(
  db: D1Database,
  input: RotateServerKeyVersionInput,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE settings SET value = ?
         WHERE key = ? AND value = ?`,
      )
      .bind(
        String(input.nextVersion),
        SETTING_KEYS.serverKeyVersion,
        String(input.expectedVersion),
      ),
    db
      .prepare(
        `INSERT INTO settings (key, value)
         SELECT ?, ?
         WHERE (SELECT value FROM settings WHERE key = ?) = ?
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(
        SETTING_KEYS.serverRotationState,
        input.rotationState,
        SETTING_KEYS.serverKeyVersion,
        String(input.nextVersion),
      ),
  ]);

  const versionResult = results[0];
  if (versionResult === undefined) {
    throw new Error('Database operation returned no result: rotateServerKeyVersion');
  }
  return versionResult.meta.changes === 1;
}

/**
 * Active accounts that do not yet hold a seal for `keyVersion`. Used to fill a
 * grant gap after a rotation.
 */
export async function listAccountsMissingServerKey(
  db: D1Database,
  keyVersion: number,
): Promise<AccountServerKeyGap[]> {
  return queryAll<AccountServerKeyGap>(
    db,
    `SELECT a.id AS accountId, a.username AS username
     FROM accounts a
     LEFT JOIN server_keys sk
       ON sk.account_id = a.id AND sk.key_version = ?
     WHERE a.status = 'active' AND sk.account_id IS NULL
     ORDER BY a.id ASC`,
    [keyVersion],
  );
}

/**
 * Versions that are in use (by messages or the current server version) but
 * missing from one account's seal set. Messages are never deleted, so old
 * versions remain in use until the account is granted them.
 */
export async function listMissingServerKeyVersions(
  db: D1Database,
  accountId: number,
): Promise<number[]> {
  const rows = await queryAll<ServerKeyVersionRow>(
    db,
    `WITH in_use(keyVersion) AS (
       SELECT DISTINCT key_version FROM messages
       UNION
       SELECT CAST(value AS INTEGER) FROM settings
       WHERE key = ? AND CAST(value AS INTEGER) > 0
     )
     SELECT keyVersion FROM in_use
     WHERE keyVersion NOT IN (
       SELECT key_version FROM server_keys WHERE account_id = ?
     )
     ORDER BY keyVersion ASC`,
    [SETTING_KEYS.serverKeyVersion, accountId],
  );

  return rows.map((row) => row.keyVersion);
}

/** Delete every seal held by an account, used by admin password reset. */
export async function deleteServerKeysForAccount(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM server_keys WHERE account_id = ?`,
    [accountId],
  );
  return result.meta.changes;
}

export async function insertServerKey(
  db: D1Database,
  input: CreateServerKeyInput,
): Promise<ServerKeyRow> {
  const row = await queryOne<ServerKeyRow>(
    db,
    `INSERT INTO server_keys (account_id, key_version, sealed_key, created_at)
     VALUES (?, ?, ?, ?)
     RETURNING ${SERVER_KEY_COLUMNS}`,
    [input.accountId, input.keyVersion, input.sealedKey, input.createdAt],
  );

  return requireRow(row, 'insertServerKey');
}

/**
 * Insert a grant batch. D1 runs a batch as one transaction, so a duplicate row
 * rolls back the whole batch instead of leaving a partial grant set.
 */
export async function insertServerKeys(
  db: D1Database,
  inputs: readonly CreateServerKeyInput[],
): Promise<number> {
  if (inputs.length === 0) {
    return 0;
  }

  const statements = inputs.map((input) =>
    db
      .prepare(
        `INSERT INTO server_keys (account_id, key_version, sealed_key, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(input.accountId, input.keyVersion, input.sealedKey, input.createdAt),
  );

  await db.batch(statements);
  return inputs.length;
}

/* -------------------------------------------------------------------------- */
/* M3 grant and rotation primitives                                           */
/* -------------------------------------------------------------------------- */

/** Every active member, with the public key a granter needs. Ordered by id. */
export async function listActiveKeyMembers(
  db: D1Database,
): Promise<ActiveKeyMember[]> {
  return queryAll<ActiveKeyMember>(
    db,
    `SELECT id, public_key AS publicKey, key_suite AS keySuite
     FROM accounts
     WHERE status = 'active'
     ORDER BY id ASC`,
  );
}

/**
 * Versions held by at least one active member. Disabled accounts are ignored so
 * a removed member's old seals cannot keep an unusable version in the grant
 * candidate list.
 */
export async function listActiveAccountSealVersions(
  db: D1Database,
): Promise<ActiveAccountSealVersion[]> {
  return queryAll<ActiveAccountSealVersion>(
    db,
    `SELECT a.id AS accountId, sk.key_version AS keyVersion
     FROM accounts a
     JOIN server_keys sk ON sk.account_id = a.id
     WHERE a.status = 'active'
     ORDER BY a.id ASC, sk.key_version ASC`,
  );
}

/** Account rows needed to validate a batch of seal targets. */
export async function listAccountKeyTargets(
  db: D1Database,
  accountIds: readonly number[],
): Promise<AccountKeyTarget[]> {
  if (accountIds.length === 0) {
    return [];
  }

  const placeholders = accountIds.map(() => '?').join(', ');
  return queryAll<AccountKeyTarget>(
    db,
    `SELECT id, key_suite AS keySuite, status
     FROM accounts
     WHERE id IN (${placeholders})`,
    accountIds,
  );
}

/**
 * Whether any active member is missing a version held by some active member.
 * One EXISTS query; this is the `grantsPending` flag in GET /api/sync.
 */
export async function hasUngrantedServerKeyVersions(
  db: D1Database,
): Promise<boolean> {
  const row = await queryOne<{ pending: number }>(
    db,
    `SELECT EXISTS (
       SELECT 1
       FROM accounts member
       WHERE member.status = 'active'
         AND EXISTS (
           SELECT 1
           FROM server_keys held
           JOIN accounts holder
             ON holder.id = held.account_id AND holder.status = 'active'
           WHERE held.key_version NOT IN (
             SELECT own.key_version
             FROM server_keys own
             WHERE own.account_id = member.id
           )
         )
     ) AS pending`,
  );
  return (row?.pending ?? 0) === 1;
}

/**
 * Insert a grant batch with `INSERT OR IGNORE`, so several granters can race
 * harmlessly. D1 runs the batch as one transaction. The trailing conditional
 * update moves `granting` back to `idle` only when every active member now
 * holds `currentVersion`; it is gated on the version staying the one we
 * checked so a concurrent rotation cannot be mistaken for coverage.
 */
export async function grantServerKeys(
  db: D1Database,
  inputs: readonly CreateServerKeyInput[],
  currentVersion: number,
): Promise<GrantServerKeysResult> {
  if (inputs.length === 0) {
    return { written: 0, skipped: 0 };
  }

  const inserts = inputs.map((input) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO server_keys
           (account_id, key_version, sealed_key, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(
        input.accountId,
        input.keyVersion,
        input.sealedKey,
        input.createdAt,
      ),
  );

  const settleState = db
    .prepare(
      `UPDATE settings
       SET value = 'idle'
       WHERE key = ?
         AND value = 'granting'
         AND (SELECT value FROM settings WHERE key = ?) = ?
         AND NOT EXISTS (
           SELECT 1
           FROM accounts a
           WHERE a.status = 'active'
             AND NOT EXISTS (
               SELECT 1
               FROM server_keys sk
               WHERE sk.account_id = a.id AND sk.key_version = ?
             )
         )`,
    )
    .bind(
      SETTING_KEYS.serverRotationState,
      SETTING_KEYS.serverKeyVersion,
      String(currentVersion),
      currentVersion,
    );

  const results = await db.batch([...inserts, settleState]);

  let written = 0;
  for (let index = 0; index < inputs.length; index += 1) {
    if ((results[index]?.meta.changes ?? 0) === 1) {
      written += 1;
    }
  }

  return { written, skipped: inputs.length - written };
}

/**
 * Atomic bulk rotation. The first statement claims `toVersion` and writes a
 * request-specific marker into `server.rotation_state` in one compare-and-swap.
 * Every later statement is gated on that marker, so a loser whose CAS fails
 * writes no seals and cannot clobber the winner's grant set. The final
 * statement replaces the marker with the real `idle`/`granting` state using
 * coverage computed inside the same transaction.
 */
export async function rotateServerKeysBatch(
  db: D1Database,
  input: RotateServerKeysBatchInput,
): Promise<boolean> {
  const mark = `rotating:${crypto.randomUUID()}`;

  const claimVersion = db
    .prepare(
      `INSERT INTO settings (key, value)
       SELECT ?, ?
       WHERE COALESCE((SELECT value FROM settings WHERE key = ?), '0') = ?
       UNION ALL
       SELECT ?, ?
       WHERE COALESCE((SELECT value FROM settings WHERE key = ?), '0') = ?
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(
      SETTING_KEYS.serverKeyVersion,
      String(input.toVersion),
      SETTING_KEYS.serverKeyVersion,
      String(input.fromVersion),
      SETTING_KEYS.serverRotationState,
      mark,
      SETTING_KEYS.serverKeyVersion,
      String(input.fromVersion),
    );

  const sealWrites = input.seals.map((seal) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO server_keys
           (account_id, key_version, sealed_key, created_at)
         SELECT ?, ?, ?, ?
         WHERE (SELECT value FROM settings WHERE key = ?) = ?
           AND (SELECT value FROM settings WHERE key = ?) = ?`,
      )
      .bind(
        seal.accountId,
        input.toVersion,
        seal.sealedKey,
        seal.createdAt,
        SETTING_KEYS.serverRotationState,
        mark,
        SETTING_KEYS.serverKeyVersion,
        String(input.toVersion),
      ),
  );

  const settleState = db
    .prepare(
      `INSERT INTO settings (key, value)
       SELECT ?,
         CASE WHEN EXISTS (
           SELECT 1
           FROM accounts a
           WHERE a.status = 'active'
             AND NOT EXISTS (
               SELECT 1
               FROM server_keys sk
               WHERE sk.account_id = a.id AND sk.key_version = ?
             )
         ) THEN ? ELSE ? END
       WHERE (SELECT value FROM settings WHERE key = ?) = ?
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(
      SETTING_KEYS.serverRotationState,
      input.toVersion,
      'granting',
      'idle',
      SETTING_KEYS.serverRotationState,
      mark,
    );

  const results = await db.batch([claimVersion, ...sealWrites, settleState]);
  const claim = results[0];
  return claim !== undefined && claim.meta.changes > 0;
}
