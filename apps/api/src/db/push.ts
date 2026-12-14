// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryAll, queryOne, requireRow, runStatement } from './query';
import type {
  CreatePushSubscriptionInput,
  PushSubscriptionRow,
} from './types';

const PUSH_COLUMNS = `
  id,
  account_id AS accountId,
  endpoint,
  p256dh,
  auth,
  created_at AS createdAt
`;

export async function insertPushSubscription(
  db: D1Database,
  input: CreatePushSubscriptionInput,
): Promise<PushSubscriptionRow> {
  const row = await queryOne<PushSubscriptionRow>(
    db,
    `INSERT INTO push_subscriptions (id, account_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING ${PUSH_COLUMNS}`,
    [
      input.id,
      input.accountId,
      input.endpoint,
      input.p256dh,
      input.auth,
      input.createdAt,
    ],
  );

  return requireRow(row, 'insertPushSubscription');
}

/**
 * Insert only while the account is under its subscription cap. The COUNT check
 * runs inside the INSERT statement so two concurrent registrations cannot both
 * pass a separate read-then-write check. Returns null when the cap is reached.
 */
export async function insertPushSubscriptionWithinLimit(
  db: D1Database,
  input: CreatePushSubscriptionInput,
  max: number,
): Promise<PushSubscriptionRow | null> {
  return queryOne<PushSubscriptionRow>(
    db,
    `INSERT INTO push_subscriptions (id, account_id, endpoint, p256dh, auth, created_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM push_subscriptions WHERE account_id = ?) < ?
     RETURNING ${PUSH_COLUMNS}`,
    [
      input.id,
      input.accountId,
      input.endpoint,
      input.p256dh,
      input.auth,
      input.createdAt,
      input.accountId,
      max,
    ],
  );
}

export async function listPushSubscriptions(
  db: D1Database,
  accountId: number,
): Promise<PushSubscriptionRow[]> {
  return queryAll<PushSubscriptionRow>(
    db,
    `SELECT ${PUSH_COLUMNS} FROM push_subscriptions
     WHERE account_id = ?
     ORDER BY created_at ASC, id ASC`,
    [accountId],
  );
}

/**
 * Endpoints are globally unique because a browser push endpoint identifies one
 * device subscription, not one Bothy account. Callers must still check the
 * owning account before treating a row as the caller's.
 */
export async function getPushSubscriptionByEndpoint(
  db: D1Database,
  endpoint: string,
): Promise<PushSubscriptionRow | null> {
  return queryOne<PushSubscriptionRow>(
    db,
    `SELECT ${PUSH_COLUMNS} FROM push_subscriptions WHERE endpoint = ?`,
    [endpoint],
  );
}

/**
 * Refresh the browser keys for an existing subscription without changing its
 * id, owner, endpoint, or creation time. A push service may rotate the client
 * keys while keeping the same endpoint.
 */
export async function updatePushSubscriptionKeys(
  db: D1Database,
  id: string,
  p256dh: string,
  auth: string,
): Promise<PushSubscriptionRow | null> {
  return queryOne<PushSubscriptionRow>(
    db,
    `UPDATE push_subscriptions SET p256dh = ?, auth = ?
     WHERE id = ?
     RETURNING ${PUSH_COLUMNS}`,
    [p256dh, auth, id],
  );
}

/** Delete one endpoint only when it belongs to the caller. */
export async function deletePushSubscriptionForAccountByEndpoint(
  db: D1Database,
  accountId: number,
  endpoint: string,
): Promise<boolean> {
  const result = await runStatement(
    db,
    `DELETE FROM push_subscriptions
     WHERE account_id = ? AND endpoint = ?`,
    [accountId, endpoint],
  );
  return result.meta.changes > 0;
}

/**
 * Active subscribers other than the sender, ordered deterministically so the
 * bounded fan-out picks the oldest subscriptions consistently. The caller
 * passes `PUSH_FANOUT_MAX` as the limit.
 */
export async function listActivePushSubscriptionsExcept(
  db: D1Database,
  accountId: number,
  limit: number,
): Promise<PushSubscriptionRow[]> {
  return queryAll<PushSubscriptionRow>(
    db,
    `SELECT
       p.id AS id,
       p.account_id AS accountId,
       p.endpoint AS endpoint,
       p.p256dh AS p256dh,
       p.auth AS auth,
       p.created_at AS createdAt
     FROM push_subscriptions p
     JOIN accounts a ON a.id = p.account_id
     WHERE a.status = 'active' AND p.account_id != ?
     ORDER BY p.created_at ASC, p.id ASC
     LIMIT ?`,
    [accountId, limit],
  );
}

export async function countPushSubscriptions(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const row = await queryOne<{ count: number }>(
    db,
    `SELECT COUNT(*) AS count FROM push_subscriptions WHERE account_id = ?`,
    [accountId],
  );
  return row?.count ?? 0;
}

export async function deletePushSubscription(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const result = await runStatement(
    db,
    `DELETE FROM push_subscriptions WHERE id = ?`,
    [id],
  );
  return result.meta.changes > 0;
}

export async function deletePushSubscriptionsForAccount(
  db: D1Database,
  accountId: number,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM push_subscriptions WHERE account_id = ?`,
    [accountId],
  );
  return result.meta.changes;
}
