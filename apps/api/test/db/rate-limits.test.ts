// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  blockRateLimit,
  consumeRateLimit,
  deleteRateLimitsBefore,
  getRateLimit,
} from '../../src/db';
import { resetDatabase, TEST_DB } from './helpers';

const WINDOW_MS = 60_000;
const NOW = '2026-12-11T12:00:00.000Z';

function consume(now: string, limit = 2) {
  return consumeRateLimit(TEST_DB, {
    scope: 'login-password:ip',
    key: 'ip:203.0.113.10',
    limit,
    windowMs: WINDOW_MS,
    now,
  });
}

describe('rate_limits queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('allows requests up to the limit, then blocks the bucket', async () => {
    const first = await consume(NOW);
    expect(first).toMatchObject({
      allowed: true,
      count: 1,
      windowStart: NOW,
      blockedUntil: null,
    });

    const second = await consume('2026-12-11T12:00:01.000Z');
    expect(second).toMatchObject({
      allowed: true,
      count: 2,
      windowStart: NOW,
      blockedUntil: null,
    });

    const third = await consume('2026-12-11T12:00:02.000Z');
    expect(third.allowed).toBe(false);
    expect(third.count).toBe(3);
    expect(third.windowStart).toBe(NOW);
    expect(third.blockedUntil).toBe('2026-12-11T12:01:02.000Z');

    const blocked = await consume('2026-12-11T12:00:30.000Z');
    expect(blocked.allowed).toBe(false);
    expect(blocked.count).toBe(3);
    expect(blocked.windowStart).toBe(NOW);
    expect(blocked.blockedUntil).toBe('2026-12-11T12:01:02.000Z');
  });

  it('resets the window and clears the block after it expires', async () => {
    await consume(NOW);
    await consume('2026-12-11T12:00:01.000Z');
    await consume('2026-12-11T12:00:02.000Z');

    const reset = await consume('2026-12-11T12:02:00.000Z');
    expect(reset).toMatchObject({
      allowed: true,
      count: 1,
      windowStart: '2026-12-11T12:02:00.000Z',
      blockedUntil: null,
    });
  });

  it('resets an expired window even when it was not blocked', async () => {
    await consume(NOW, 10);
    const reset = await consume('2026-12-11T12:01:00.000Z', 10);

    expect(reset).toMatchObject({
      allowed: true,
      count: 1,
      windowStart: '2026-12-11T12:01:00.000Z',
      blockedUntil: null,
    });
  });

  it('keeps separate buckets per scope and key', async () => {
    await consume(NOW);

    const otherKey = await consumeRateLimit(TEST_DB, {
      scope: 'login-password:ip',
      key: 'ip:198.51.100.20',
      limit: 2,
      windowMs: WINDOW_MS,
      now: NOW,
    });
    const otherScope = await consumeRateLimit(TEST_DB, {
      scope: 'salt:ip',
      key: 'ip:203.0.113.10',
      limit: 2,
      windowMs: WINDOW_MS,
      now: NOW,
    });

    expect(otherKey.count).toBe(1);
    expect(otherScope.count).toBe(1);
    expect(await getRateLimit(TEST_DB, 'login-password:ip', 'ip:203.0.113.10'))
      .toMatchObject({ count: 1 });
  });

  it('forces a shared block and refuses consumption until it expires', async () => {
    const blocked = await blockRateLimit(TEST_DB, {
      scope: 'login-totp:pending-token',
      key: 'pending:abc',
      blockedUntil: '2026-12-11T12:10:00.000Z',
      now: NOW,
    });
    expect(blocked).toMatchObject({
      scope: 'login-totp:pending-token',
      key: 'pending:abc',
      count: 0,
      windowStart: NOW,
      blockedUntil: '2026-12-11T12:10:00.000Z',
    });

    const during = await consumeRateLimit(TEST_DB, {
      scope: 'login-totp:pending-token',
      key: 'pending:abc',
      limit: 5,
      windowMs: WINDOW_MS,
      now: '2026-12-11T12:05:00.000Z',
    });
    expect(during.allowed).toBe(false);
    expect(during.count).toBe(0);
    expect(during.blockedUntil).toBe('2026-12-11T12:10:00.000Z');

    const after = await consumeRateLimit(TEST_DB, {
      scope: 'login-totp:pending-token',
      key: 'pending:abc',
      limit: 5,
      windowMs: WINDOW_MS,
      now: '2026-12-11T12:11:00.000Z',
    });
    expect(after).toMatchObject({
      allowed: true,
      count: 1,
      windowStart: '2026-12-11T12:11:00.000Z',
      blockedUntil: null,
    });
  });

  it('deletes only old, unblocked buckets', async () => {
    await consume('2026-12-11T10:00:00.000Z', 10);
    await blockRateLimit(TEST_DB, {
      scope: 'setup:ip',
      key: 'ip:203.0.113.10',
      blockedUntil: '2026-12-11T13:00:00.000Z',
      now: NOW,
    });

    expect(
      await deleteRateLimitsBefore(
        TEST_DB,
        '2026-12-11T11:00:00.000Z',
        NOW,
      ),
    ).toBe(1);
    expect(
      await getRateLimit(TEST_DB, 'login-password:ip', 'ip:203.0.113.10'),
    ).toBeNull();
    expect(
      await getRateLimit(TEST_DB, 'setup:ip', 'ip:203.0.113.10'),
    ).not.toBeNull();
  });

  it('rejects an invalid timestamp instead of writing a bad window', async () => {
    await expect(
      consumeRateLimit(TEST_DB, {
        scope: 'x',
        key: 'y',
        limit: 1,
        windowMs: WINDOW_MS,
        now: 'not-a-date',
      }),
    ).rejects.toThrow();
    expect(await getRateLimit(TEST_DB, 'x', 'y')).toBeNull();
  });
});
