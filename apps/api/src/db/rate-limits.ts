// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryOne, runStatement } from './query';
import type {
  BlockRateLimitInput,
  ConsumeRateLimitInput,
  RateLimitDecision,
  RateLimitRow,
} from './types';

const RATE_LIMIT_COLUMNS = `
  scope,
  key,
  count,
  window_start AS windowStart,
  blocked_until AS blockedUntil
`;

function toIso(value: Date | string): string {
  return typeof value === 'string' ? value : value.toISOString();
}

export async function getRateLimit(
  db: D1Database,
  scope: string,
  key: string,
): Promise<RateLimitRow | null> {
  return queryOne<RateLimitRow>(
    db,
    `SELECT ${RATE_LIMIT_COLUMNS} FROM rate_limits
     WHERE scope = ? AND key = ?`,
    [scope, key],
  );
}

/**
 * Consume one request from a rate-limit bucket atomically.
 *
 * The upsert resets an expired window, increments a live window, leaves an
 * active block untouched, and sets `blocked_until` when the new count exceeds
 * the policy limit. All comparisons happen inside one prepared statement, so
 * concurrent isolates cannot race between a read and a write.
 */
export async function consumeRateLimit(
  db: D1Database,
  input: ConsumeRateLimitInput,
): Promise<RateLimitDecision> {
  const now = toIso(input.now);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) {
    throw new Error('Invalid rate-limit timestamp');
  }

  const cutoff = new Date(nowMs - input.windowMs).toISOString();
  const blockedUntil = new Date(nowMs + input.windowMs).toISOString();

  const row = await queryOne<RateLimitRow>(
    db,
    `INSERT INTO rate_limits (scope, key, count, window_start, blocked_until)
     VALUES (?, ?, 1, ?, NULL)
     ON CONFLICT(scope, key) DO UPDATE SET
       count = CASE
         WHEN rate_limits.blocked_until IS NOT NULL AND rate_limits.blocked_until > ?
           THEN rate_limits.count
         WHEN rate_limits.window_start <= ?
           THEN 1
         ELSE rate_limits.count + 1
       END,
       window_start = CASE
         WHEN rate_limits.blocked_until IS NOT NULL AND rate_limits.blocked_until > ?
           THEN rate_limits.window_start
         WHEN rate_limits.window_start <= ?
           THEN ?
         ELSE rate_limits.window_start
       END,
       blocked_until = CASE
         WHEN rate_limits.blocked_until IS NOT NULL AND rate_limits.blocked_until > ?
           THEN rate_limits.blocked_until
         WHEN rate_limits.window_start <= ?
           THEN NULL
         WHEN rate_limits.count + 1 > ?
           THEN ?
         ELSE rate_limits.blocked_until
       END
     RETURNING ${RATE_LIMIT_COLUMNS}`,
    [
      input.scope,
      input.key,
      now,
      now,
      cutoff,
      now,
      cutoff,
      now,
      now,
      cutoff,
      input.limit,
      blockedUntil,
    ],
  );

  if (row === null) {
    throw new Error('Database operation returned no row: consumeRateLimit');
  }

  return {
    allowed:
      row.count <= input.limit &&
      (row.blockedUntil === null || row.blockedUntil <= now),
    count: row.count,
    windowStart: row.windowStart,
    blockedUntil: row.blockedUntil,
  };
}

/**
 * Force a block without consuming a request. Shared through D1 so every
 * isolate observes the same block.
 */
export async function blockRateLimit(
  db: D1Database,
  input: BlockRateLimitInput,
): Promise<RateLimitRow> {
  const now = toIso(input.now);
  const row = await queryOne<RateLimitRow>(
    db,
    `INSERT INTO rate_limits (scope, key, count, window_start, blocked_until)
     VALUES (?, ?, 0, ?, ?)
     ON CONFLICT(scope, key) DO UPDATE
       SET blocked_until = excluded.blocked_until
     RETURNING ${RATE_LIMIT_COLUMNS}`,
    [input.scope, input.key, now, input.blockedUntil],
  );

  if (row === null) {
    throw new Error('Database operation returned no row: blockRateLimit');
  }
  return row;
}

/**
 * Delete old buckets whose window has passed and whose block, if any, has also
 * expired.
 */
export async function deleteRateLimitsBefore(
  db: D1Database,
  cutoff: string,
  now: string = cutoff,
): Promise<number> {
  const result = await runStatement(
    db,
    `DELETE FROM rate_limits
     WHERE window_start < ? AND (blocked_until IS NULL OR blocked_until <= ?)`,
    [cutoff, now],
  );
  return result.meta.changes;
}
