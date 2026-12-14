// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  AUDIT_RETENTION_DAYS,
  MEDIA_RETENTION_BATCH_SIZE,
  RATE_LIMIT_RETENTION_DAYS,
} from '@bothy/shared/config';

import {
  deleteAdminAuditBefore,
  deleteExpiredLoginPending,
  deleteExpiredPasswordResets,
  deleteRateLimitsBefore,
  listExpiredMedia,
  markMediaDeleted,
  mediaObjectKey,
} from './db';

/**
 * Scheduled retention. Every pass is bounded and idempotent: expired media is
 * removed in batches of `MEDIA_RETENTION_BATCH_SIZE`, and the remaining tables
 * use a single cutoff delete. A pass never drains an unbounded object store and
 * never touches messages, channels, accounts, keys, or unexpired media.
 *
 * Retention only reads and writes the database and R2. It never logs ids,
 * tokens, endpoints, or media bytes; the scheduled handler logs only a safe
 * event name if the pass fails.
 */

const DAY_MS = 24 * 60 * 60 * 1_000;

export interface RetentionEnv {
  readonly DB: D1Database;
  readonly MEDIA: R2Bucket;
}

export interface RetentionSummary {
  readonly media: number;
  readonly loginPending: number;
  readonly passwordResets: number;
  readonly rateLimits: number;
  readonly adminAudit: number;
}

/**
 * Delete the R2 object for each expired media row, then mark the row. A row is
 * marked only after its object is gone, so a transient R2 failure is retried on
 * the next pass instead of leaving an orphaned object behind. A missing object
 * is fine; `delete` succeeds in that case.
 */
async function purgeExpiredMedia(
  env: RetentionEnv,
  now: Date,
): Promise<number> {
  const rows = await listExpiredMedia(
    env.DB,
    now,
    MEDIA_RETENTION_BATCH_SIZE,
  );
  const deletedAt = now.toISOString();
  let marked = 0;

  for (const row of rows) {
    try {
      await env.MEDIA.delete(mediaObjectKey(row.id));
    } catch {
      // Do not mark a row deleted while its object may still exist. A later
      // pass retries it, so the batch never silently leaks an R2 object.
      continue;
    }
    const updated = await markMediaDeleted(env.DB, row.id, deletedAt);
    if (updated !== null) {
      marked += 1;
    }
  }

  return marked;
}

export async function runRetention(
  env: RetentionEnv,
  now: Date,
): Promise<RetentionSummary> {
  const nowIso = now.toISOString();

  const media = await purgeExpiredMedia(env, now);
  const loginPending = await deleteExpiredLoginPending(env.DB, nowIso);
  const passwordResets = await deleteExpiredPasswordResets(env.DB, nowIso);

  const rateLimitCutoff = new Date(
    now.getTime() - RATE_LIMIT_RETENTION_DAYS * DAY_MS,
  ).toISOString();
  const rateLimits = await deleteRateLimitsBefore(
    env.DB,
    rateLimitCutoff,
    nowIso,
  );

  const auditCutoff = new Date(
    now.getTime() - AUDIT_RETENTION_DAYS * DAY_MS,
  ).toISOString();
  const adminAudit = await deleteAdminAuditBefore(env.DB, auditCutoff);

  return { media, loginPending, passwordResets, rateLimits, adminAudit };
}
