// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  AUDIT_RETENTION_DAYS,
  MEDIA_RETENTION_BATCH_SIZE,
  MEDIA_RETENTION_DAYS,
} from '@bothy/shared/config';
import { createExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createLoginPending,
  createPasswordReset,
  insertMedia,
  markMediaDeleted,
  writeAdminAudit,
} from '../src/db';
import worker from '../src/index';
import { makeEnv } from './helpers';
import {
  createTestAccount,
  resetDatabase,
  TEST_DB,
} from './db/helpers';
import { resetMediaBucket, TEST_BUCKET } from './media/helpers';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;
const OLD_MEDIA = new Date(
  NOW.getTime() - (MEDIA_RETENTION_DAYS + 1) * DAY_MS,
).toISOString();

async function runScheduled(
  env: ReturnType<typeof makeEnv> = makeEnv(),
): Promise<void> {
  const ctx = createExecutionContext();
  await worker.scheduled(
    {
      scheduledTime: NOW.getTime(),
      cron: '17 3 * * *',
      noRetry() {
        // The handler always completes; a failure is logged, not retried here.
      },
    },
    env,
    ctx,
  );
}

async function countRows(
  table: string,
  where = '',
  values: readonly unknown[] = [],
): Promise<number> {
  const statement = TEST_DB.prepare(
    `SELECT COUNT(*) AS count FROM ${table}${where.length > 0 ? ` WHERE ${where}` : ''}`,
  );
  const row = await (values.length > 0
    ? statement.bind(...values)
    : statement
  ).first<{ count: number }>();
  return row?.count ?? 0;
}

async function insertRateLimit(
  scope: string,
  key: string,
  windowStart: string,
  blockedUntil: string | null,
): Promise<void> {
  await TEST_DB.prepare(
    `INSERT INTO rate_limits (scope, key, count, window_start, blocked_until)
     VALUES (?, ?, 1, ?, ?)`,
  )
    .bind(scope, key, windowStart, blockedUntil)
    .run();
}

async function mediaDeletedAt(id: string): Promise<string | null> {
  const row = await TEST_DB.prepare(
    'SELECT deleted_at AS deletedAt FROM media WHERE id = ?',
  )
    .bind(id)
    .first<{ deletedAt: string | null }>();
  return row?.deletedAt ?? null;
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
  await resetMediaBucket();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scheduled retention', () => {
  it('removes only expired rows and objects, keeps avatars and fresh data, and is idempotent', async () => {
    const account = await createTestAccount();
    const recent = NOW.toISOString();

    await insertMedia(TEST_DB, {
      id: 'old-image',
      accountId: account.id,
      kind: 'image',
      bytes: 3,
      createdAt: OLD_MEDIA,
    });
    await insertMedia(TEST_DB, {
      id: 'old-avatar',
      accountId: account.id,
      kind: 'avatar',
      bytes: 3,
      createdAt: OLD_MEDIA,
    });
    await insertMedia(TEST_DB, {
      id: 'recent-image',
      accountId: account.id,
      kind: 'image',
      bytes: 3,
      createdAt: recent,
    });
    await insertMedia(TEST_DB, {
      id: 'already-deleted',
      accountId: account.id,
      kind: 'image',
      bytes: 3,
      createdAt: OLD_MEDIA,
    });

    for (const id of ['old-image', 'old-avatar', 'recent-image', 'already-deleted']) {
      await TEST_BUCKET.put(`media/${id}`, new Uint8Array([1, 2, 3]));
    }
    await markMediaDeleted(TEST_DB, 'already-deleted', NOW.toISOString());

    await createLoginPending(TEST_DB, {
      id: 'expired-pending',
      accountId: account.id,
      createdAt: OLD_MEDIA,
      expiresAt: new Date(NOW.getTime() - 1_000).toISOString(),
    });
    await createLoginPending(TEST_DB, {
      id: 'fresh-pending',
      accountId: account.id,
      createdAt: recent,
      expiresAt: new Date(NOW.getTime() + 5 * 60_000).toISOString(),
    });

    await createPasswordReset(TEST_DB, {
      id: 'expired-reset',
      accountId: account.id,
      createdBy: account.id,
      createdAt: OLD_MEDIA,
      expiresAt: new Date(NOW.getTime() - 1_000).toISOString(),
    });
    await createPasswordReset(TEST_DB, {
      id: 'fresh-reset',
      accountId: account.id,
      createdBy: account.id,
      createdAt: recent,
      expiresAt: new Date(NOW.getTime() + 60 * 60_000).toISOString(),
    });

    const oldWindow = new Date(NOW.getTime() - 2 * DAY_MS).toISOString();
    await insertRateLimit('old:ip', 'ip:old', oldWindow, null);
    await insertRateLimit('fresh:ip', 'ip:fresh', recent, null);
    await insertRateLimit(
      'blocked:ip',
      'ip:blocked',
      oldWindow,
      new Date(NOW.getTime() + 60 * 60_000).toISOString(),
    );

    const oldAudit = new Date(
      NOW.getTime() - (AUDIT_RETENTION_DAYS + 1) * DAY_MS,
    ).toISOString();
    await writeAdminAudit(TEST_DB, {
      accountId: account.id,
      action: 'member.role',
      target: 'old',
      ip: null,
      createdAt: oldAudit,
    });
    await writeAdminAudit(TEST_DB, {
      accountId: account.id,
      action: 'member.role',
      target: 'fresh',
      ip: null,
      createdAt: recent,
    });

    await runScheduled();

    expect(await mediaDeletedAt('old-image')).toBe(NOW.toISOString());
    expect(await TEST_BUCKET.head('media/old-image')).toBeNull();
    expect(await mediaDeletedAt('old-avatar')).toBeNull();
    expect(await TEST_BUCKET.head('media/old-avatar')).not.toBeNull();
    expect(await mediaDeletedAt('recent-image')).toBeNull();
    expect(await TEST_BUCKET.head('media/recent-image')).not.toBeNull();
    expect(await mediaDeletedAt('already-deleted')).toBe(NOW.toISOString());
    expect(await TEST_BUCKET.head('media/already-deleted')).not.toBeNull();

    expect(await countRows('login_pending', 'id = ?', ['expired-pending'])).toBe(0);
    expect(await countRows('login_pending', 'id = ?', ['fresh-pending'])).toBe(1);
    expect(await countRows('password_resets', 'id = ?', ['expired-reset'])).toBe(0);
    expect(await countRows('password_resets', 'id = ?', ['fresh-reset'])).toBe(1);
    expect(await countRows('rate_limits', 'scope = ?', ['old:ip'])).toBe(0);
    expect(await countRows('rate_limits', 'scope = ?', ['fresh:ip'])).toBe(1);
    expect(await countRows('rate_limits', 'scope = ?', ['blocked:ip'])).toBe(1);
    expect(await countRows('admin_audit', 'target = ?', ['old'])).toBe(0);
    expect(await countRows('admin_audit', 'target = ?', ['fresh'])).toBe(1);

    // A second pass has nothing left to do and does not disturb live rows.
    await runScheduled();
    expect(await mediaDeletedAt('old-image')).toBe(NOW.toISOString());
    expect(await mediaDeletedAt('old-avatar')).toBeNull();
    expect(await countRows('login_pending')).toBe(1);
    expect(await countRows('password_resets')).toBe(1);
    expect(await countRows('rate_limits')).toBe(2);
    expect(await countRows('admin_audit')).toBe(1);
  });

  it('does not mark media when the R2 delete fails, then retries on the next pass', async () => {
    const account = await createTestAccount();
    await insertMedia(TEST_DB, {
      id: 'r2-failure',
      accountId: account.id,
      kind: 'image',
      bytes: 1,
      createdAt: OLD_MEDIA,
    });
    await TEST_BUCKET.put('media/r2-failure', new Uint8Array([1]));

    const failingEnv = {
      ...makeEnv(),
      MEDIA: {
        delete: async () => {
          throw new Error('R2 unavailable');
        },
      } as unknown as R2Bucket,
    };

    await runScheduled(failingEnv);
    expect(await mediaDeletedAt('r2-failure')).toBeNull();
    expect(await TEST_BUCKET.head('media/r2-failure')).not.toBeNull();

    await runScheduled();
    expect(await mediaDeletedAt('r2-failure')).toBe(NOW.toISOString());
    expect(await TEST_BUCKET.head('media/r2-failure')).toBeNull();
  });

  it('marks at most MEDIA_RETENTION_BATCH_SIZE media rows per pass', async () => {
    const account = await createTestAccount();
    const total = MEDIA_RETENTION_BATCH_SIZE + 5;

    for (let index = 0; index < total; index += 1) {
      const id = `old-${index}`;
      await insertMedia(TEST_DB, {
        id,
        accountId: account.id,
        kind: 'image',
        bytes: 1,
        createdAt: OLD_MEDIA,
      });
      await TEST_BUCKET.put(`media/${id}`, new Uint8Array([1]));
    }

    await runScheduled();
    expect(await countRows('media', 'deleted_at IS NOT NULL')).toBe(
      MEDIA_RETENTION_BATCH_SIZE,
    );
    expect((await TEST_BUCKET.list()).objects).toHaveLength(
      total - MEDIA_RETENTION_BATCH_SIZE,
    );

    await runScheduled();
    expect(await countRows('media', 'deleted_at IS NOT NULL')).toBe(total);
    expect((await TEST_BUCKET.list()).objects).toHaveLength(0);

    await runScheduled();
    expect(await countRows('media', 'deleted_at IS NOT NULL')).toBe(total);
    expect((await TEST_BUCKET.list()).objects).toHaveLength(0);
  });
});

describe('scheduled logging', () => {
  it('logs only a safe config_error event when configuration is invalid', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await runScheduled(makeEnv({ SETUP_TOKEN: undefined }));

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(JSON.stringify({ event: 'config_error' }));
  });

  it('logs only a safe retention_error event when the pass fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const brokenDb = {
      prepare() {
        throw new Error('sensitive database detail');
      },
    } as unknown as D1Database;

    await runScheduled(makeEnv({ DB: brokenDb }));

    expect(spy).toHaveBeenCalledTimes(1);
    const logged = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(logged)).toEqual({ event: 'retention_error' });
    expect(logged).not.toContain('sensitive');
  });
});
