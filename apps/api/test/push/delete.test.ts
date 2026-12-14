// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ApiErrorResponse } from '@bothy/shared';
import { PUSH_ENDPOINT_MAX_LENGTH } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { getPushSubscriptionByEndpoint } from '../../src/db';
import { resetDatabase, TEST_DB } from '../db/helpers';
import {
  readJson,
  requestApi,
  requestJson,
  TEST_ORIGIN,
} from '../helpers';
import { expectNoContentHeaders } from '../admin/helpers';
import { accountWithSession, addSubscription, pushEndpoint } from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('DELETE /api/push/subscribe', () => {
  it('requires a session', async () => {
    const alice = await accountWithSession('alice');
    const endpoint = pushEndpoint('device-1');
    await addSubscription(alice.account, endpoint);

    const response = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE' },
    );

    expect(response.status).toBe(401);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
    expect(await getPushSubscriptionByEndpoint(TEST_DB, endpoint)).not.toBeNull();
  });

  it('requires the exact Origin, X-Bothy: 1, and JSON', async () => {
    const { cookie } = await accountWithSession('alice');
    const endpoint = pushEndpoint('device-2');

    const noOrigin = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', origin: null, cookie },
    );
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', origin: 'https://evil.example.com', cookie },
    );
    expect(wrongOrigin.status).toBe(403);

    const noXBothy = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', cookie, headers: { 'X-Bothy': '' } },
    );
    expect(noXBothy.status).toBe(403);

    const wrongType = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', cookie, headers: { 'Content-Type': 'text/plain' } },
    );
    expect(wrongType.status).toBe(415);
  });

  it('deletes the caller subscription and is idempotent', async () => {
    const { account, cookie } = await accountWithSession('alice');
    const endpoint = pushEndpoint('device-3');
    await addSubscription(account, endpoint);

    const first = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', cookie },
    );
    expectNoContentHeaders(first);
    expect(await getPushSubscriptionByEndpoint(TEST_DB, endpoint)).toBeNull();

    const second = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', cookie },
    );
    expectNoContentHeaders(second);
    expect(await getPushSubscriptionByEndpoint(TEST_DB, endpoint)).toBeNull();
  });

  it('never deletes another account subscription', async () => {
    const alice = await accountWithSession('alice');
    const bob = await accountWithSession('bob');
    const endpoint = pushEndpoint('alice-device');
    await addSubscription(alice.account, endpoint);

    const response = await requestJson(
      '/api/push/subscribe',
      { endpoint },
      { method: 'DELETE', cookie: bob.cookie },
    );

    expectNoContentHeaders(response);
    expect(await getPushSubscriptionByEndpoint(TEST_DB, endpoint)).not.toBeNull();
  });

  it('rejects unknown fields and oversized endpoints', async () => {
    const { cookie } = await accountWithSession('alice');

    const unknown = await requestJson(
      '/api/push/subscribe',
      { endpoint: pushEndpoint('device-4'), extra: true },
      { method: 'DELETE', cookie },
    );
    expect(unknown.status).toBe(400);

    const oversized = await requestJson(
      '/api/push/subscribe',
      { endpoint: `https://push.example.com/${'a'.repeat(PUSH_ENDPOINT_MAX_LENGTH)}` },
      { method: 'DELETE', cookie },
    );
    expect(oversized.status).toBe(400);

    const empty = await requestJson(
      '/api/push/subscribe',
      { endpoint: '' },
      { method: 'DELETE', cookie },
    );
    expect(empty.status).toBe(400);
  });

  it('rejects GET and OPTIONS with the documented Allow header', async () => {
    for (const method of ['GET', 'OPTIONS']) {
      const response = await requestApi('/api/push/subscribe', {
        method,
        origin: TEST_ORIGIN,
      });
      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('POST, DELETE');
    }
  });
});
