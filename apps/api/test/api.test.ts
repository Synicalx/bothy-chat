import type { ApiErrorResponse, PublicConfig } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';
import { describe, expect, it } from 'vitest';

import type { RawEnv } from '../src/config';
import {
  expectBaseHeaders,
  expectNoCors,
  makeEnv,
  readJson,
  requestApi,
  TEST_ORIGIN,
  TEST_TOTP_ENC_KEY,
} from './helpers';

async function readConfig(env: RawEnv = makeEnv()): Promise<PublicConfig> {
  const response = await requestApi('/api/config', { env });
  expect(response.status).toBe(200);
  expectBaseHeaders(response);
  expectNoCors(response);
  return readJson<PublicConfig>(response);
}

describe('GET /api/health', () => {
  it('returns the documented health body', async () => {
    const response = await requestApi('/api/health');

    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expectNoCors(response);
    expect(await readJson(response)).toEqual({ ok: true });
  });
});

describe('GET /api/config', () => {
  it('returns M1 defaults and the fixed key suite', async () => {
    const body = await readConfig();

    expect(body).toEqual({
      serverName: 'Chat',
      setupRequired: true,
      gifEnabled: false,
      pushEnabled: false,
      selfPasswordChangeEnabled: false,
      keySuite: KEY_SUITE,
    });
    expect(Object.hasOwn(body, 'vapidPublicKey')).toBe(false);
  });

  it('uses SERVER_NAME for branding and the explicit password setting', async () => {
    const body = await readConfig(
      makeEnv({ SERVER_NAME: 'The Bothy', ALLOW_SELF_PASSWORD_CHANGE: 'true' }),
    );

    expect(body.serverName).toBe('The Bothy');
    expect(body.selfPasswordChangeEnabled).toBe(true);
  });

  it('exposes the client-direct GIF key only when configured', async () => {
    const body = await readConfig(
      makeEnv({
        KLIPY_API_KEY: 'klipy-test-key',
        VAPID_PUBLIC_KEY: 'vapid-public-key',
        VAPID_PRIVATE_KEY: 'vapid-private-key',
      }),
    );

    expect(body.gifEnabled).toBe(true);
    expect(body.gifProvider).toBe('klipy');
    expect(body.gifClientKey).toBe('klipy-test-key');
    // Push remains unimplemented in M7.
    expect(body.pushEnabled).toBe(false);
    expect(Object.hasOwn(body, 'vapidPublicKey')).toBe(false);
  });

  it('omits the GIF key and does not advertise the picker when unset', async () => {
    const body = await readConfig();

    expect(body.gifEnabled).toBe(false);
    expect(Object.hasOwn(body, 'gifProvider')).toBe(false);
    expect(Object.hasOwn(body, 'gifClientKey')).toBe(false);
  });

  it('parses ALLOW_SELF_PASSWORD_CHANGE explicitly', async () => {
    const cases: ReadonlyArray<{ value: string | undefined; enabled: boolean }> = [
      { value: undefined, enabled: false },
      { value: '', enabled: false },
      { value: 'false', enabled: false },
      { value: 'true', enabled: true },
      { value: 'TRUE', enabled: true },
    ];

    for (const { value, enabled } of cases) {
      const body = await readConfig(makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: value }));
      expect(body.selfPasswordChangeEnabled).toBe(enabled);
    }
  });

  it('never exposes VAPID values while push is unimplemented in M1', async () => {
    const env = makeEnv({
      VAPID_PUBLIC_KEY: 'vapid-public-value',
      VAPID_PRIVATE_KEY: 'vapid-private-value',
    });

    const response = await requestApi('/api/config', { env });
    const text = await response.text();

    expect(text).not.toContain('vapid-public-value');
    expect(text).not.toContain('vapid-private-value');
    expect(text).not.toContain('VAPID_PRIVATE_KEY');
  });

  it('never exposes secrets, instance slug, or the allowed origin', async () => {
    const setupSecret = 'setup-secret-value';
    const vapidPrivateSecret = 'vapid-private-secret';
    const instanceSlugSecret = 'instance-slug-secret';

    const env = makeEnv({
      SERVER_NAME: 'Brand',
      INSTANCE_SLUG: instanceSlugSecret,
      SETUP_TOKEN: setupSecret,
      TOTP_ENC_KEY: TEST_TOTP_ENC_KEY,
      VAPID_PRIVATE_KEY: vapidPrivateSecret,
    });

    const response = await requestApi('/api/config', { env });
    const text = await response.text();

    for (const secret of [
      setupSecret,
      TEST_TOTP_ENC_KEY,
      vapidPrivateSecret,
      instanceSlugSecret,
    ]) {
      expect(text).not.toContain(secret);
    }
    for (const key of [
      'SETUP_TOKEN',
      'TOTP_ENC_KEY',
      'VAPID_PRIVATE_KEY',
      'INSTANCE_SLUG',
      'ALLOWED_ORIGIN',
    ]) {
      expect(text).not.toContain(key);
    }
    expect(text).not.toContain(TEST_ORIGIN);

    const body: unknown = JSON.parse(text);
    expect(Object.keys(body as object).sort()).toEqual([
      'gifEnabled',
      'keySuite',
      'pushEnabled',
      'selfPasswordChangeEnabled',
      'serverName',
      'setupRequired',
    ]);
  });
});

describe('configuration failures', () => {
  it('refuses to serve when SETUP_TOKEN is missing and returns a generic error', async () => {
    const env = makeEnv({
      SETUP_TOKEN: undefined,
      TOTP_ENC_KEY: TEST_TOTP_ENC_KEY,
    });

    const response = await requestApi('/api/config', { env });

    expect(response.status).toBe(500);
    expectBaseHeaders(response);
    expectNoCors(response);

    const text = await response.text();
    const body: unknown = JSON.parse(text);
    expect(body).toEqual({
      error: { code: 'internal', message: 'Internal server error' },
    });
    expect(text).not.toContain('SETUP_TOKEN');
    expect(text).not.toContain(TEST_TOTP_ENC_KEY);
  });

  it('returns a generic error for invalid required configuration', async () => {
    const env = makeEnv({ ALLOWED_ORIGIN: 'https://chat.example.com/path' });
    const response = await requestApi('/api/health', { env });

    expect(response.status).toBe(500);
    expectBaseHeaders(response);
    expectNoCors(response);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'internal', message: 'Internal server error' },
    });
  });
});

describe('same-origin reads', () => {
  it('allows reads with no Origin header', async () => {
    const response = await requestApi('/api/health');
    expect(response.status).toBe(200);
    expectNoCors(response);
  });

  it('allows an exact Origin match', async () => {
    const response = await requestApi('/api/config', { origin: TEST_ORIGIN });
    expect(response.status).toBe(200);
    expectNoCors(response);
  });

  it('rejects a mismatched Origin', async () => {
    const response = await requestApi('/api/config', { origin: 'https://evil.example.com' });

    expect(response.status).toBe(403);
    expectBaseHeaders(response);
    expectNoCors(response);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'forbidden', message: 'Forbidden' },
    });
  });

  it('rejects Origin: null', async () => {
    const response = await requestApi('/api/health', { origin: 'null' });

    expect(response.status).toBe(403);
    expectBaseHeaders(response);
    expectNoCors(response);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'forbidden', message: 'Forbidden' },
    });
  });

  it('rejects an origin with a trailing slash', async () => {
    const response = await requestApi('/api/health', { origin: `${TEST_ORIGIN}/` });
    expect(response.status).toBe(403);
  });
});

describe('method handling', () => {
  it('returns method_not_allowed for every non-GET method without CORS headers', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const response = await requestApi('/api/health', { method });

      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('GET');
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson<ApiErrorResponse>(response)).toEqual({
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
    }
  });

  it('returns method_not_allowed for HEAD', async () => {
    const response = await requestApi('/api/health', { method: 'HEAD' });

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
    expectBaseHeaders(response);
    expectNoCors(response);
  });
});

describe('routing', () => {
  it('returns not_found for unknown API routes', async () => {
    for (const path of ['/api/nope', '/', '/api/health/', '/api/health/extra']) {
      const response = await requestApi(path);

      expect(response.status, path).toBe(404);
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson<ApiErrorResponse>(response)).toEqual({
        error: { code: 'not_found', message: 'Not found' },
      });
    }
  });

  it('has no server-side GIF search proxy', async () => {
    const response = await requestApi('/api/gifs/search?q=cat');

    expect(response.status).toBe(404);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
  });
});

describe('query validation', () => {
  it('rejects unknown query parameters before the handler runs', async () => {
    for (const path of [
      '/api/health?foo=bar',
      '/api/config?foo=bar',
      '/api/health?foo',
      '/api/health?__proto__=x',
      '/api/health?constructor=x',
    ]) {
      const response = await requestApi(path);

      expect(response.status, path).toBe(400);
      expectBaseHeaders(response);
      expectNoCors(response);
      expect(await readJson<ApiErrorResponse>(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }
  });

  it('rejects duplicate query parameters', async () => {
    const response = await requestApi('/api/health?foo=1&foo=2');

    expect(response.status).toBe(400);
    expect(await readJson<ApiErrorResponse>(response)).toEqual({
      error: { code: 'bad_request', message: 'Bad request' },
    });
  });

  it('accepts an empty query string', async () => {
    const response = await requestApi('/api/health?');
    expect(response.status).toBe(200);
  });
});
