// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { env } from 'cloudflare:test';
import { HSTS_MAX_AGE_SECONDS } from '@bothy/shared/config';
import { expect } from 'vitest';

import { createSession } from '../../src/db';
import type { AccountRow } from '../../src/db';
import { hashToken, newToken } from '../../src/auth/tokens';
import type { RawEnv } from '../../src/config';
import {
  expectNoCors,
  requestApi,
  requestJson,
  TEST_ORIGIN,
} from '../helpers';

export const TEST_DB: D1Database = env.DB;

export interface SessionCookie {
  readonly sid: string;
  readonly cookie: string;
}

export async function createSessionFor(
  account: AccountRow,
): Promise<SessionCookie> {
  const sid = newToken();
  const now = new Date();
  await createSession(TEST_DB, {
    id: await hashToken(sid),
    accountId: account.id,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1_000).toISOString(),
    lastSeenAt: now.toISOString(),
  });
  return { sid, cookie: `sid=${sid}` };
}

export function mutationHeaders(
  code?: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { 'X-Bothy': '1', ...extra };
  if (code !== undefined) {
    headers['X-TOTP-Code'] = code;
  }
  return headers;
}

export interface MutationOptions {
  readonly cookie?: string;
  readonly code?: string;
  readonly method?: string;
  readonly env?: RawEnv;
  readonly headers?: Record<string, string>;
  /** `null` omits Origin entirely; defaults to the exact test origin. */
  readonly origin?: string | null;
}

/** A member PATCH is the only JSON mutation whose path itself selects PATCH. */
function defaultMethod(path: string): string {
  return /^\/api\/members\/[^/]+$/.test(path) ? 'PATCH' : 'POST';
}

/** Send a JSON mutation with Origin and X-Bothy by default. */
export function jsonMutation(
  path: string,
  body: unknown,
  options: MutationOptions = {},
): Promise<Response> {
  return requestJson(path, body, {
    method: options.method ?? defaultMethod(path),
    cookie: options.cookie,
    env: options.env,
    origin: options.origin,
    headers: mutationHeaders(options.code, options.headers),
  });
}

/** Send a mutation with no body (DELETE or header-only POST). */
export function emptyMutation(
  path: string,
  options: Omit<MutationOptions, 'origin'> & { readonly origin?: string } = {},
): Promise<Response> {
  return requestApi(path, {
    method: options.method ?? 'POST',
    origin: options.origin ?? TEST_ORIGIN,
    cookie: options.cookie,
    env: options.env,
    headers: mutationHeaders(options.code, options.headers),
  });
}

export function expectNoContentHeaders(response: Response): void {
  expect(response.status).toBe(204);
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
  expect(response.headers.get('Content-Type')).toBeNull();
  expectNoCors(response);
}

export interface ResetFixture {
  readonly token: string;
  readonly id: string;
}

export async function insertReset(
  accountId: number,
  createdBy: number,
  options: {
    readonly token?: string;
    readonly expiresAt?: string;
    readonly usedAt?: string | null;
  } = {},
): Promise<ResetFixture> {
  const token = options.token ?? newToken();
  const id = await hashToken(token);
  const now = new Date();
  await TEST_DB.prepare(
    `INSERT INTO password_resets
       (id, account_id, created_by, created_at, expires_at, used_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      accountId,
      createdBy,
      now.toISOString(),
      options.expiresAt ??
        new Date(now.getTime() + 24 * 60 * 60 * 1_000).toISOString(),
      options.usedAt ?? null,
    )
    .run();
  return { token, id };
}

export async function insertSeal(
  accountId: number,
  keyVersion = 1,
): Promise<void> {
  await TEST_DB.prepare(
    `INSERT INTO server_keys (account_id, key_version, sealed_key, created_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(accountId, keyVersion, 'c2VhbGVkLWtleQ==', new Date().toISOString())
    .run();
}

export async function insertPushSubscription(accountId: number): Promise<void> {
  await TEST_DB.prepare(
    `INSERT INTO push_subscriptions (id, account_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      accountId,
      `https://push.example.com/${crypto.randomUUID()}`,
      'p256dh-value',
      'auth-value',
      new Date().toISOString(),
    )
    .run();
}

export async function insertMessage(
  channelId: number,
  senderId: number,
  keyVersion = 1,
): Promise<void> {
  await TEST_DB.prepare(
    `INSERT INTO messages (id, channel_id, sender_id, key_version, ciphertext, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      channelId,
      senderId,
      keyVersion,
      new Uint8Array([0x01, 2, 3, 4]).buffer,
      new Date().toISOString(),
    )
    .run();
}

export async function countRows(
  table:
    | 'accounts'
    | 'sessions'
    | 'server_keys'
    | 'push_subscriptions'
    | 'password_resets'
    | 'invites'
    | 'admin_audit'
    | 'messages',
  where = '',
  values: readonly unknown[] = [],
): Promise<number> {
  const statement = TEST_DB.prepare(
    `SELECT COUNT(*) AS count FROM ${table}${where.length > 0 ? ` WHERE ${where}` : ''}`,
  );
  const row = await (values.length > 0
    ? statement.bind(...values)
    : statement
  ).first<{ count: number }>();
  return row?.count ?? 0;
}
