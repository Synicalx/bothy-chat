// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { MAX_JSON_BODY_BYTES } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase } from '../db/helpers';
import { seedAccount, TEST_DB } from '../auth/helpers';
import {
  expectNoCors,
  readJson,
  requestApi,
  TEST_ORIGIN,
} from '../helpers';
import { createSessionFor, jsonMutation, mutationHeaders } from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('method handling for the M2 admin surface', () => {
  it('returns 405 with the allowed methods and no CORS headers', async () => {
    const cases: ReadonlyArray<{ path: string; method: string; allow: string }> = [
      { path: '/api/members', method: 'POST', allow: 'GET' },
      { path: '/api/members/1', method: 'GET', allow: 'PATCH, DELETE' },
      { path: '/api/members/1', method: 'PUT', allow: 'PATCH, DELETE' },
      { path: '/api/members/1/reset', method: 'DELETE', allow: 'POST' },
      { path: '/api/invites', method: 'DELETE', allow: 'GET, POST' },
      { path: '/api/invites/validate', method: 'GET', allow: 'POST' },
      { path: '/api/invites/00000000-0000-4000-8000-000000000000', method: 'GET', allow: 'DELETE' },
      { path: '/api/reset/validate', method: 'GET', allow: 'POST' },
      { path: '/api/reset', method: 'GET', allow: 'POST' },
      { path: '/api/account/password', method: 'GET', allow: 'POST' },
      { path: '/api/audit', method: 'PUT', allow: 'GET' },
    ];

    for (const { path, method, allow } of cases) {
      const response = await requestApi(path, { method });
      expect(response.status, `${method} ${path}`).toBe(405);
      expect(response.headers.get('Allow'), `${method} ${path}`).toBe(allow);
      expectNoCors(response);
      expect(await readJson(response)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
    }
  });

  it('returns 405 for OPTIONS and HEAD on the new routes', async () => {
    for (const method of ['OPTIONS', 'HEAD']) {
      const response = await requestApi('/api/members', { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET');
      expectNoCors(response);
    }
  });

  it('returns 404 for unknown nested paths', async () => {
    const response = await requestApi('/api/members/1/nope');
    expect(response.status).toBe(404);
    expect(await readJson(response)).toMatchObject({ error: { code: 'not_found' } });
  });
});

describe('origin and mutation header rules', () => {
  it('requires an exact Origin and X-Bothy on member and invite mutations', async () => {
    const body = { role: 'admin' };

    const noOrigin = await jsonMutation('/api/members/1', body, { origin: null });
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await jsonMutation('/api/members/1', body, {
      origin: 'https://evil.example.com',
    });
    expect(wrongOrigin.status).toBe(403);

    const nullOrigin = await jsonMutation('/api/members/1', body, { origin: 'null' });
    expect(nullOrigin.status).toBe(403);

    const noXBothy = await jsonMutation('/api/members/1', body, {
      headers: { 'X-Bothy': '' },
    });
    expect(noXBothy.status).toBe(403);

    // Origin and X-Bothy pass, then the session guard runs.
    const accepted = await jsonMutation('/api/members/1', body, { origin: TEST_ORIGIN });
    expect(accepted.status).toBe(401);
    expect(await readJson(accepted)).toMatchObject({ error: { code: 'unauthorized' } });

    const inviteNoXBothy = await jsonMutation(
      '/api/invites',
      {},
      { headers: { 'X-Bothy': '0' } },
    );
    expect(inviteNoXBothy.status).toBe(403);
  });

  it('allows reads without Origin but rejects a mismatched Origin', async () => {
    expect((await requestApi('/api/members')).status).toBe(401);
    expect(
      (await requestApi('/api/members', { origin: TEST_ORIGIN })).status,
    ).toBe(401);
    expect(
      (await requestApi('/api/members', { origin: 'https://evil.example.com' })).status,
    ).toBe(403);
  });
});

describe('content type and body caps', () => {
  it('requires application/json for bodies on the new routes', async () => {
    for (const { path, method } of [
      { path: '/api/members/1', method: 'PATCH' },
      { path: '/api/invites', method: 'POST' },
      { path: '/api/reset/validate', method: 'POST' },
    ]) {
      const response = await requestApi(path, {
        method,
        origin: TEST_ORIGIN,
        headers: {
          'Content-Type': 'text/plain',
          'X-Bothy': '1',
        },
        body: '{}',
      });
      expect(response.status, path).toBe(415);
      expect(await readJson(response)).toEqual({
        error: { code: 'unsupported_media_type', message: 'Unsupported media type' },
      });
    }
  });

  it('caps the body at 128KB before parsing', async () => {
    const oversized = 'x'.repeat(MAX_JSON_BODY_BYTES + 1);

    for (const { path, method } of [
      { path: '/api/members/1', method: 'PATCH' },
      { path: '/api/invites', method: 'POST' },
      { path: '/api/reset', method: 'POST' },
    ]) {
      const response = await requestApi(path, {
        method,
        origin: TEST_ORIGIN,
        headers: { 'Content-Type': 'application/json', 'X-Bothy': '1' },
        body: oversized,
      });
      expect(response.status, path).toBe(413);
    }
  });

  it('rejects malformed JSON', async () => {
    const response = await requestApi('/api/invites', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'Content-Type': 'application/json', 'X-Bothy': '1' },
      body: '{',
    });
    expect(response.status).toBe(400);
  });
});

describe('path and query validation', () => {
  it('rejects malformed member ids before the handler', async () => {
    for (const id of ['0', '-1', 'abc', '1.5', '01', '99999999999999999999999']) {
      const response = await jsonMutation(`/api/members/${id}`, { role: 'admin' });
      expect(response.status, id).toBe(400);
    }
  });

  it('rejects malformed invite ids and returns not_found for an unknown UUID', async () => {
    const malformed = await requestApi('/api/invites/not-a-uuid', {
      method: 'DELETE',
      origin: TEST_ORIGIN,
      headers: mutationHeaders(),
    });
    expect(malformed.status).toBe(400);

    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    const unknown = await requestApi(
      '/api/invites/00000000-0000-4000-8000-000000000000',
      {
        method: 'DELETE',
        origin: TEST_ORIGIN,
        cookie: session.cookie,
        headers: mutationHeaders(),
      },
    );
    expect(unknown.status).toBe(404);
  });

  it('keeps static validate routes out of the dynamic id route', async () => {
    const invite = await jsonMutation('/api/invites/validate', { code: 'unknown' });
    expect(invite.status).toBe(403);
    expect(await readJson(invite)).toMatchObject({ error: { code: 'invite_invalid' } });

    const reset = await jsonMutation('/api/reset/validate', { token: 'unknown' });
    expect(reset.status).toBe(403);
    expect(await readJson(reset)).toMatchObject({ error: { code: 'reset_invalid' } });
  });

  it('rejects unknown fields and malformed queries', async () => {
    const bodies: ReadonlyArray<{ path: string; body: unknown }> = [
      { path: '/api/members/1', body: { role: 'admin', extra: true } },
      { path: '/api/invites', body: { expiresInHours: 7, extra: true } },
      { path: '/api/invites/validate', body: { code: 'x', extra: true } },
      { path: '/api/reset/validate', body: { token: 'x', extra: true } },
      { path: '/api/reset', body: { token: 'x', extra: true } },
      { path: '/api/account/password', body: { currentAuthKey: 'x', extra: true } },
    ];

    for (const { path, body } of bodies) {
      const response = await jsonMutation(path, body);
      expect(response.status, path).toBe(400);
    }

    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    const query = await requestApi('/api/audit?limit=1&extra=2', {
      cookie: session.cookie,
    });
    expect(query.status).toBe(400);
  });
});
