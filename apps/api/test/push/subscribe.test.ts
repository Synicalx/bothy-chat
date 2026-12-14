// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ApiErrorResponse } from '@bothy/shared';
import {
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_SUBSCRIPTIONS_MAX,
  RATE_LIMITS,
} from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getPushSubscriptionByEndpoint,
  listPushSubscriptions,
} from '../../src/db';
import {
  expectPresent,
  resetDatabase,
  TEST_DB,
} from '../db/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
  requestJson,
  TEST_ORIGIN,
} from '../helpers';
import {
  accountWithSession,
  addSubscription,
  pushEndpoint,
} from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

function subscribeBody(
  endpoint = pushEndpoint('device-1'),
  keys: { readonly p256dh: string; readonly auth: string } = {
    p256dh: 'p256dh-value',
    auth: 'auth-value',
  },
): { endpoint: string; keys: { p256dh: string; auth: string } } {
  return { endpoint, keys };
}

async function rowCount(): Promise<number> {
  const row = await TEST_DB.prepare(
    'SELECT COUNT(*) AS count FROM push_subscriptions',
  ).first<{ count: number }>();
  return row?.count ?? 0;
}

describe('POST /api/push/subscribe authentication and headers', () => {
  it('requires a session', async () => {
    const response = await requestJson('/api/push/subscribe', subscribeBody());

    expect(response.status).toBe(401);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
    expect(await rowCount()).toBe(0);
  });

  it('allows only POST and DELETE', async () => {
    const { cookie } = await accountWithSession('alice');

    const get = await requestApi('/api/push/subscribe', { method: 'GET' });
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toBe('POST, DELETE');

    const options = await requestApi('/api/push/subscribe', { method: 'OPTIONS' });
    expect(options.status).toBe(405);
    expect(options.headers.get('Allow')).toBe('POST, DELETE');

    const head = await requestApi('/api/push/subscribe', { method: 'HEAD' });
    expect(head.status).toBe(405);

    const put = await requestApi('/api/push/subscribe', {
      method: 'PUT',
      cookie,
      origin: TEST_ORIGIN,
      headers: { 'X-Bothy': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(subscribeBody()),
    });
    expect(put.status).toBe(405);
  });

  it('requires the exact Origin, X-Bothy: 1, and JSON', async () => {
    const { cookie } = await accountWithSession('alice');
    const body = subscribeBody();

    const noOrigin = await requestJson('/api/push/subscribe', body, { origin: null });
    expect(noOrigin.status).toBe(403);

    const nullOrigin = await requestJson('/api/push/subscribe', body, { origin: 'null' });
    expect(nullOrigin.status).toBe(403);

    const wrongOrigin = await requestJson('/api/push/subscribe', body, {
      origin: 'https://evil.example.com',
    });
    expect(wrongOrigin.status).toBe(403);

    const noXBothy = await requestJson('/api/push/subscribe', body, {
      headers: { 'X-Bothy': '' },
    });
    expect(noXBothy.status).toBe(403);

    const wrongType = await requestJson('/api/push/subscribe', body, {
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(wrongType.status).toBe(415);

    const malformed = await requestJson('/api/push/subscribe', '{', { cookie });
    expect(malformed.status).toBe(400);

    expect(await rowCount()).toBe(0);
  });
});

describe('POST /api/push/subscribe validation', () => {
  it('rejects non-public, credentialed, and malformed endpoints', async () => {
    const { cookie } = await accountWithSession('alice');

    const rejected: readonly string[] = [
      'http://push.example.com/device',
      'ftp://push.example.com/device',
      'not a url',
      'https://user:pass@push.example.com/device',
      'https://user@push.example.com/device',
      'https://127.0.0.1/device',
      'https://127.1/device',
      'https://[::1]/device',
      'https://[fe80::1]/device',
      'https://localhost/device',
      'https://localhost./device',
      'https://app.localhost/device',
      'https://printer.local/device',
      'https://db.internal/device',
      'https://thing.home.arpa/device',
      'https://0.0.0.0/device',
      'https://10.0.0.1/device',
      'https://172.16.0.1/device',
      'https://192.168.1.1/device',
      'https://169.254.1.1/device',
      `https://push.example.com/${'a'.repeat(PUSH_ENDPOINT_MAX_LENGTH)}`,
    ];

    for (const endpoint of rejected) {
      const response = await requestJson(
        '/api/push/subscribe',
        subscribeBody(endpoint),
        { cookie },
      );
      expect(response.status, endpoint).toBe(400);
      expect(await readJson<ApiErrorResponse>(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }

    expect(await rowCount()).toBe(0);
  });

  it('accepts path, query, and a non-default port', async () => {
    const { cookie } = await accountWithSession('alice');
    const endpoint = 'https://push.example.com:8443/device?token=abc-123';

    const response = await requestJson(
      '/api/push/subscribe',
      subscribeBody(endpoint),
      { cookie },
    );

    expect(response.status).toBe(201);
    expect(await rowCount()).toBe(1);
  });

  it('rejects malformed keys and unknown fields', async () => {
    const { cookie } = await accountWithSession('alice');

    const bodies: readonly unknown[] = [
      { endpoint: pushEndpoint('a') },
      { endpoint: pushEndpoint('a'), keys: null },
      { ...subscribeBody(pushEndpoint('a')), keys: { p256dh: '', auth: 'auth-value' } },
      { ...subscribeBody(pushEndpoint('a')), keys: { p256dh: 'p256dh-value', auth: '' } },
      {
        ...subscribeBody(pushEndpoint('a')),
        keys: { p256dh: 'a', auth: 'auth-value' },
      },
      {
        ...subscribeBody(pushEndpoint('a')),
        keys: { p256dh: 'not base64url!', auth: 'auth-value' },
      },
      {
        ...subscribeBody(pushEndpoint('a')),
        keys: { p256dh: 'p256dh-value', auth: 'has space' },
      },
      {
        ...subscribeBody(pushEndpoint('a')),
        keys: {
          p256dh: 'a'.repeat(PUSH_ENDPOINT_MAX_LENGTH + 1),
          auth: 'auth-value',
        },
      },
      {
        ...subscribeBody(pushEndpoint('a')),
        keys: { p256dh: 'p256dh-value', auth: 'auth-value', extra: 'x' },
      },
      { ...subscribeBody(pushEndpoint('a')), extra: true },
      { endpoint: pushEndpoint('a'), keys: { p256dh: 'p256dh-value' } },
    ];

    for (const body of bodies) {
      const response = await requestJson('/api/push/subscribe', body, { cookie });
      expect(response.status, JSON.stringify(body).slice(0, 100)).toBe(400);
    }

    expect(await rowCount()).toBe(0);
  });
});

describe('POST /api/push/subscribe storage', () => {
  it('stores a subscription for the session account and returns 201', async () => {
    const { account, cookie } = await accountWithSession('alice');
    const body = subscribeBody(pushEndpoint('device-2'));

    const response = await requestJson('/api/push/subscribe', body, { cookie });

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    expectNoCors(response);

    const stored = expectPresent(
      await getPushSubscriptionByEndpoint(TEST_DB, body.endpoint),
    );
    expect(stored.accountId).toBe(account.id);
    expect(stored.p256dh).toBe(body.keys.p256dh);
    expect(stored.auth).toBe(body.keys.auth);
    expect(Number.isNaN(Date.parse(stored.createdAt))).toBe(false);
    expect(await rowCount()).toBe(1);
  });

  it('updates keys for the same endpoint without creating a duplicate', async () => {
    const { account, cookie } = await accountWithSession('alice');
    const endpoint = pushEndpoint('device-3');

    const first = await requestJson(
      '/api/push/subscribe',
      subscribeBody(endpoint, { p256dh: 'old-p256dh', auth: 'old-auth' }),
      { cookie },
    );
    expect(first.status).toBe(201);
    const original = expectPresent(await getPushSubscriptionByEndpoint(TEST_DB, endpoint));

    const second = await requestJson(
      '/api/push/subscribe',
      subscribeBody(endpoint, { p256dh: 'new-p256dh', auth: 'new-auth' }),
      { cookie },
    );
    expect(second.status).toBe(201);

    const rows = await listPushSubscriptions(TEST_DB, account.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: original.id,
      endpoint,
      p256dh: 'new-p256dh',
      auth: 'new-auth',
      createdAt: original.createdAt,
    });
  });

  it('refuses to let another account take over an endpoint', async () => {
    const alice = await accountWithSession('alice');
    const bob = await accountWithSession('bob');
    const endpoint = pushEndpoint('shared-device');

    await requestJson(
      '/api/push/subscribe',
      subscribeBody(endpoint, { p256dh: 'alice-p256dh', auth: 'alice-auth' }),
      { cookie: alice.cookie },
    );

    const hijack = await requestJson(
      '/api/push/subscribe',
      subscribeBody(endpoint, { p256dh: 'bob-p256dh', auth: 'bob-auth' }),
      { cookie: bob.cookie },
    );

    expect(hijack.status).toBe(409);
    expect(await readJson<ApiErrorResponse>(hijack)).toEqual({
      error: { code: 'conflict', message: 'Conflict' },
    });

    const stored = expectPresent(await getPushSubscriptionByEndpoint(TEST_DB, endpoint));
    expect(stored.accountId).toBe(alice.account.id);
    expect(stored.p256dh).toBe('alice-p256dh');
    expect(stored.auth).toBe('alice-auth');
  });

  it('enforces the per-account cap but still refreshes an existing endpoint', async () => {
    const { account, cookie } = await accountWithSession('alice');
    const existingEndpoint = pushEndpoint('device-0');
    for (let index = 0; index < PUSH_SUBSCRIPTIONS_MAX; index += 1) {
      await addSubscription(account, index === 0 ? existingEndpoint : pushEndpoint(`device-${index}`));
    }

    const overCap = await requestJson(
      '/api/push/subscribe',
      subscribeBody(pushEndpoint('one-too-many')),
      { cookie },
    );
    expect(overCap.status).toBe(409);
    expect(await rowCount()).toBe(PUSH_SUBSCRIPTIONS_MAX);

    const refresh = await requestJson(
      '/api/push/subscribe',
      subscribeBody(existingEndpoint, { p256dh: 'refreshed-keys', auth: 'refreshed-auth1' }),
      { cookie },
    );
    expect(refresh.status).toBe(201);
    expect(await rowCount()).toBe(PUSH_SUBSCRIPTIONS_MAX);

    const stored = expectPresent(
      await getPushSubscriptionByEndpoint(TEST_DB, existingEndpoint),
    );
    expect(stored.p256dh).toBe('refreshed-keys');
    expect(stored.auth).toBe('refreshed-auth1');
  });

  it('limits registrations per account with the shared push policy', async () => {
    const { cookie } = await accountWithSession('alice');

    for (let index = 0; index < RATE_LIMITS.pushSubscribe.limit; index += 1) {
      const response = await requestJson(
        '/api/push/subscribe',
        subscribeBody(pushEndpoint(`limited-${index}`)),
        { cookie },
      );
      expect(response.status, String(index)).toBe(201);
    }

    const limited = await requestJson(
      '/api/push/subscribe',
      subscribeBody(pushEndpoint('limited-over')),
      { cookie },
    );
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await rowCount()).toBe(RATE_LIMITS.pushSubscribe.limit);
  });
});
