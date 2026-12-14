// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { MAX_JSON_BODY_BYTES } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase } from '../db/helpers';
import { makeAuthKey, TEST_DB } from '../auth/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
  requestJson,
  TEST_ORIGIN,
} from '../helpers';

const VALID_LOGIN = { username: 'ghost', authKey: '' };

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('method and CORS handling', () => {
  it('returns method_not_allowed for OPTIONS, HEAD, and wrong methods without CORS', async () => {
    for (const method of ['OPTIONS', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await requestApi('/api/health', { method });

      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('GET');
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson(response)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
    }
  });

  it('returns method_not_allowed for OPTIONS on an unknown route', async () => {
    const response = await requestApi('/api/nope', { method: 'OPTIONS' });
    expect(response.status).toBe(405);
    expectNoCors(response);
  });

  it('returns not_found for unknown routes', async () => {
    const response = await requestApi('/api/nope');
    expect(response.status).toBe(404);
    expect(await readJson(response)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
  });
});

describe('same-origin rules', () => {
  it('allows GET reads with no Origin but rejects a mismatched or null Origin', async () => {
    expect((await requestApi('/api/health')).status).toBe(200);
    expect((await requestApi('/api/health', { origin: TEST_ORIGIN })).status).toBe(200);
    expect((await requestApi('/api/health', { origin: 'https://evil.example.com' })).status).toBe(
      403,
    );
    expect((await requestApi('/api/health', { origin: 'null' })).status).toBe(403);
  });

  it('requires an exact Origin and X-Bothy: 1 on every mutation', async () => {
    const body = { ...VALID_LOGIN, authKey: makeAuthKey() };

    const noOrigin = await requestJson('/api/login/password', body, { origin: null });
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await requestJson('/api/login/password', body, {
      origin: 'https://evil.example.com',
    });
    expect(wrongOrigin.status).toBe(403);

    const nullOrigin = await requestJson('/api/login/password', body, { origin: 'null' });
    expect(nullOrigin.status).toBe(403);

    const noXBothy = await requestJson('/api/login/password', body, {
      headers: { 'X-Bothy': '' },
    });
    expect(noXBothy.status).toBe(403);

    const wrongXBothy = await requestJson('/api/login/password', body, {
      headers: { 'X-Bothy': '0' },
    });
    expect(wrongXBothy.status).toBe(403);

    const accepted = await requestJson('/api/login/password', body);
    expect(accepted.status).toBe(401);
    expect(await readJson(accepted)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });
  });
});

describe('content type and body handling', () => {
  it('requires application/json and accepts a charset parameter', async () => {
    const body = JSON.stringify({ ...VALID_LOGIN, authKey: makeAuthKey() });

    const wrongType = await requestApi('/api/login/password', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'Content-Type': 'text/plain', 'X-Bothy': '1' },
      body,
    });
    expect(wrongType.status).toBe(415);
    expect(await readJson(wrongType)).toEqual({
      error: { code: 'unsupported_media_type', message: 'Unsupported media type' },
    });

    const withCharset = await requestApi('/api/login/password', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Bothy': '1' },
      body,
    });
    expect(withCharset.status).toBe(401);
  });

  it('rejects malformed JSON and unknown fields', async () => {
    const malformed = await requestJson('/api/login/password', '{');
    expect(malformed.status).toBe(400);

    const unknownField = await requestJson('/api/login/password', {
      ...VALID_LOGIN,
      authKey: makeAuthKey(),
      role: 'admin',
    });
    expect(unknownField.status).toBe(400);
  });

  it('caps the body at 128KB before parsing, including streamed bodies', async () => {
    const oversized = 'x'.repeat(MAX_JSON_BODY_BYTES + 1);
    const response = await requestApi('/api/login/password', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'Content-Type': 'application/json', 'X-Bothy': '1' },
      body: oversized,
    });

    expect(response.status).toBe(413);
    expect(await readJson(response)).toEqual({
      error: { code: 'payload_too_large', message: 'Payload too large' },
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(oversized));
        controller.close();
      },
    });
    const streamed = await requestApi('/api/login/password', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'Content-Type': 'application/json', 'X-Bothy': '1' },
      body: stream,
    });
    expect(streamed.status).toBe(413);
  });

  it('rejects unknown and duplicate query parameters before the handler', async () => {
    for (const path of [
      '/api/health?foo=1',
      '/api/health?foo=1&foo=2',
      '/api/accounts/salt?username=alice&extra=1',
      '/api/session?x=1',
    ]) {
      const response = await requestApi(path);
      expect(response.status, path).toBe(400);
    }
  });
});

describe('security headers and CORS on every response shape', () => {
  it('sets the full header set on success and error responses without CORS', async () => {
    const responses = [
      { name: '200', response: await requestApi('/api/health') },
      { name: '401', response: await requestApi('/api/session') },
      { name: '404', response: await requestApi('/api/nope') },
      {
        name: '405',
        response: await requestApi('/api/health', { method: 'HEAD' }),
      },
      {
        name: '403',
        response: await requestApi('/api/health', {
          origin: 'https://evil.example.com',
        }),
      },
      {
        name: '415',
        response: await requestApi('/api/login/password', {
          method: 'POST',
          origin: TEST_ORIGIN,
          headers: { 'Content-Type': 'text/plain', 'X-Bothy': '1' },
          body: JSON.stringify({ ...VALID_LOGIN, authKey: makeAuthKey() }),
        }),
      },
    ];

    for (const { name, response } of responses) {
      expect(response.status, name).toBe(Number(name));
      expectBaseHeaders(response);
      expectNoCors(response);
    }
  });
});

describe('invite and reset secrets', () => {
  it('accepts secrets only in POST bodies, never in paths or queries', async () => {
    for (const path of [
      '/api/invites/validate?code=secret-code',
      '/api/reset/validate?token=secret-token',
      '/api/reset?token=secret-token',
    ]) {
      const response = await requestApi(path);
      expect(response.status, path).toBe(405);
      expect(response.headers.get('Allow'), path).toBe('POST');
      expect(await response.text()).not.toContain('secret-');
    }

    const invite = await requestJson('/api/invites/validate', {
      code: 'secret-invite-code',
    });
    expect(invite.status).toBe(403);
    expect(await invite.text()).not.toContain('secret-invite-code');

    const reset = await requestJson('/api/reset/validate', {
      token: 'secret-reset-token',
    });
    expect(reset.status).toBe(403);
    expect(await reset.text()).not.toContain('secret-reset-token');
  });
});
