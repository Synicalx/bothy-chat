import { createExecutionContext, env as testEnv, waitOnExecutionContext } from 'cloudflare:test';
import { expect } from 'vitest';

import worker from '../src/index';
import type { RawEnv } from '../src/config';

export const TEST_ORIGIN = 'https://chat.example.com';
export const TEST_SETUP_TOKEN = 'test-only-not-a-real-setup-token';
export const TEST_TOTP_ENC_KEY = 'test-only-not-a-real-totp-enc-key';

/**
 * Fixed, non-secret values. Tests pass their own env objects to the Worker, so
 * they never depend on `.dev.vars` or `.env`.
 */
export const BASE_ENV = {
  DB: testEnv.DB,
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

export interface RequestOptions {
  readonly env?: RawEnv;
  readonly method?: string;
  /** Omit to send no Origin header; pass "null" to send `Origin: null`. */
  readonly origin?: string;
}

export async function requestApi(path: string, options: RequestOptions = {}): Promise<Response> {
  const headers = new Headers();
  if (options.origin !== undefined) {
    headers.set('Origin', options.origin);
  }

  const request = new Request(`${TEST_ORIGIN}${path}`, {
    method: options.method ?? 'GET',
    headers,
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, options.env ?? makeEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export function expectBaseHeaders(response: Response): void {
  expect(response.headers.get('Content-Type')).toContain('application/json');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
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
