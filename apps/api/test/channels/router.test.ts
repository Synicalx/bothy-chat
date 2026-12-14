// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase } from '../db/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
} from '../helpers';
import { adminFixture, TEST_DB } from './helpers';

interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string };
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('channel route methods', () => {
  it('returns method_not_allowed for unsupported methods on the collection', async () => {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const response = await requestApi('/api/channels', { method });

      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('GET, POST');
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson<ErrorBody>(response)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
    }
  });

  it('returns method_not_allowed for unsupported methods on a channel', async () => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD']) {
      const response = await requestApi('/api/channels/1', { method });

      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('PATCH');
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson<ErrorBody>(response)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
    }
  });

  it('matches the exact /api/channels route before the :id pattern', async () => {
    const admin = await adminFixture();

    const response = await requestApi('/api/channels', {
      cookie: admin.cookie,
    });
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ channels: [] });
  });

  it('has no DELETE route for channels', async () => {
    const admin = await adminFixture();

    const response = await requestApi('/api/channels/1', {
      method: 'DELETE',
      cookie: admin.cookie,
      origin: 'https://chat.example.com',
      headers: { 'X-Bothy': '1' },
    });
    expect(response.status).toBe(405);
  });
});
