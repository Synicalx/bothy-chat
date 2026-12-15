// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { createExecutionContext, env as testEnv, waitOnExecutionContext } from 'cloudflare:test';
import { HSTS_MAX_AGE_SECONDS } from '@bothy/shared/config';
import { expect } from 'vitest';

import worker from '../src/index';
import type { RawEnv } from '../src/config';
import { resetDatabase } from './db/helpers';

export const TEST_ORIGIN = 'https://chat.example.com';
export const TEST_SETUP_TOKEN = 'test-only-not-a-real-setup-token';
/** Base64 of the 32 byte ASCII string "test-only-totp-enc-key-32-bytes!". */
export const TEST_TOTP_ENC_KEY = 'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcyE=';

/**
 * Fixed, non-secret values. Tests pass their own env objects to the Worker, so
 * they never depend on `.dev.vars` or `.env`.
 */
export const BASE_ENV = {
  DB: testEnv.DB,
  MEDIA: testEnv.MEDIA,
  SERVER_NAME: 'Chat',
  INSTANCE_SLUG: 'bothy',
  ALLOW_SELF_PASSWORD_CHANGE: 'false',
  ALLOWED_ORIGIN: TEST_ORIGIN,
  SETUP_TOKEN: TEST_SETUP_TOKEN,
  TOTP_ENC_KEY: TEST_TOTP_ENC_KEY,
} satisfies RawEnv;

export function makeEnv(overrides: Partial<RawEnv> = {}): RawEnv {
  return { ...BASE_ENV, ...overrides };
}

let schemaReady = false;
let schemaPromise: Promise<void> | null = null;

/**
 * M0's health/config tests do not reset the schema themselves. Ensure the D1
 * test database has the M1 tables before the first Worker request so adding a
 * D1 read to `/api/config` does not make older tests fail.
 */
async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) {
    return;
  }
  if (schemaPromise !== null) {
    await schemaPromise;
    return;
  }

  const existing = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'accounts'")
    .first();
  if (existing !== null) {
    schemaReady = true;
    return;
  }

  schemaPromise = resetDatabase(db).then(() => {
    schemaReady = true;
  });
  try {
    await schemaPromise;
  } finally {
    schemaPromise = null;
  }
}

export interface RequestOptions {
  readonly env?: RawEnv;
  readonly method?: string;
  /** Omit to send no Origin header; pass "null" to send `Origin: null`. */
  readonly origin?: string;
  readonly headers?: Record<string, string>;
  readonly body?: BodyInit;
  /** Convenience for session tests; sets the Cookie header. */
  readonly cookie?: string;
}

export async function requestApi(path: string, options: RequestOptions = {}): Promise<Response> {
  const env = options.env ?? makeEnv();
  await ensureSchema(env.DB);

  const headers = new Headers(options.headers);
  if (options.origin !== undefined) {
    headers.set('Origin', options.origin);
  }
  if (options.cookie !== undefined) {
    headers.set('Cookie', options.cookie);
  }

  const request = new Request(`${TEST_ORIGIN}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export interface JsonRequestOptions extends Omit<RequestOptions, 'origin' | 'body' | 'method'> {
  /** `null` omits Origin entirely. Defaults to the exact test origin. */
  readonly origin?: string | null;
  readonly method?: string;
}

/** POST a JSON body with the mutation Origin and X-Bothy headers by default. */
export async function requestJson(
  path: string,
  body: unknown,
  options: JsonRequestOptions = {},
): Promise<Response> {
  const { origin, method, headers, ...rest } = options;
  const finalOrigin = origin === undefined ? TEST_ORIGIN : origin === null ? undefined : origin;
  return requestApi(path, {
    ...rest,
    method: method ?? 'POST',
    origin: finalOrigin,
    headers: {
      'Content-Type': 'application/json',
      'X-Bothy': '1',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

export function expectBaseHeaders(response: Response): void {
  expect(response.headers.get('Content-Type')).toContain('application/json');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(response.headers.get('X-Frame-Options')).toBe('DENY');
  expect(response.headers.get('Permissions-Policy')).toBe(
    'camera=(), microphone=(), geolocation=()',
  );
  expect(response.headers.get('Strict-Transport-Security')).toBe(
    `max-age=${HSTS_MAX_AGE_SECONDS}; includeSubDomains`,
  );
  expect(response.headers.get('Content-Security-Policy')).toBe(
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
}

export function expectNoCors(response: Response): void {
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  expect(response.headers.get('Access-Control-Allow-Methods')).toBeNull();
  expect(response.headers.get('Access-Control-Allow-Headers')).toBeNull();
  expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull();
}

export async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}
