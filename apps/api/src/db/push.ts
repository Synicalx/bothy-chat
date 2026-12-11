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
