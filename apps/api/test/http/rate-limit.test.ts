// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase } from '../db/helpers';
import { TEST_DB } from '../auth/helpers';
import { expectBaseHeaders, expectNoCors, readJson, requestApi } from '../helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('D1 rate limits', () => {
  it('blocks the 21st salt request from one IP and shares the block row', async () => {
    let last: Response | null = null;

    for (let index = 0; index < 21; index += 1) {
      last = await requestApi(`/api/accounts/salt?username=ghost${index}`);
    }

    if (last === null) {
      throw new Error('Expected a response');
    }
    expect(last.status).toBe(429);
    expectBaseHeaders(last);
    expectNoCors(last);
    expect(Number(last.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await readJson(last)).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests' },
    });

    const row = await TEST_DB.prepare(
      'SELECT count, blocked_until AS blockedUntil FROM rate_limits WHERE scope = ? AND key = ?',
    )
      .bind('salt:ip', 'ip:unknown')
      .first<{ count: number; blockedUntil: string | null }>();
    expect(row?.count).toBeGreaterThan(20);
    expect(row?.blockedUntil).not.toBeNull();
  });
});

describe('local rate limits', () => {
  it('blocks the 121st health request and writes a shared block row', async () => {
    let last: Response | null = null;

    for (let index = 0; index < 121; index += 1) {
      last = await requestApi('/api/health');
    }

    if (last === null) {
      throw new Error('Expected a response');
    }
    expect(last.status).toBe(429);
    expect(Number(last.headers.get('Retry-After'))).toBeGreaterThan(0);
    expectNoCors(last);

    const row = await TEST_DB.prepare(
      'SELECT blocked_until AS blockedUntil FROM rate_limits WHERE scope = ? AND key = ?',
    )
      .bind('config-health:ip', 'ip:unknown')
      .first<{ blockedUntil: string | null }>();
    expect(row?.blockedUntil).not.toBeNull();
  });
});
