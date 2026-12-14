// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { vi } from 'vitest';

import type { RawEnv } from '../../src/config';
import { base64UrlToBytes, bytesToBase64Url } from '../../src/crypto';
import { insertPushSubscription } from '../../src/db';
import type { AccountRow, PushSubscriptionRow } from '../../src/db';
import { createSessionFor } from '../admin/helpers';
import { createTestAccount, TEST_DB } from '../db/helpers';
import { makeEnv } from '../helpers';

export { TEST_DB };

export interface TestVapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

/**
 * Generate a real P-256 key pair and encode it exactly as `web-push
 * generate-vapid-keys` does: uncompressed public point and 32 byte scalar.
 */
export async function generateVapidKeys(): Promise<TestVapidKeys> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )) as JsonWebKey;
  const privateJwk = (await crypto.subtle.exportKey(
    'jwk',
    pair.privateKey,
  )) as JsonWebKey;

  const x = publicJwk.x === undefined ? null : base64UrlToBytes(publicJwk.x);
  const y = publicJwk.y === undefined ? null : base64UrlToBytes(publicJwk.y);
  const d = privateJwk.d;
  if (x === null || y === null || d === undefined) {
    throw new Error('Failed to export test VAPID keys');
  }

  const publicBytes = new Uint8Array(65);
  publicBytes[0] = 0x04;
  publicBytes.set(x, 1);
  publicBytes.set(y, 33);

  return {
    publicKey: bytesToBase64Url(publicBytes),
    privateKey: d,
  };
}

export function pushEnv(
  keys: TestVapidKeys,
  overrides: Partial<RawEnv> = {},
): RawEnv {
  return makeEnv({
    VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    ...overrides,
  });
}

export interface AccountWithSession {
  readonly account: AccountRow;
  readonly cookie: string;
}

export async function accountWithSession(
  username: string,
  status: 'active' | 'disabled' = 'active',
): Promise<AccountWithSession> {
  const account = await createTestAccount(TEST_DB, { username, status });
  const session = await createSessionFor(account);
  return { account, cookie: session.cookie };
}

export function pushEndpoint(name: string): string {
  return `https://push.example.com/${name}`;
}

export async function addSubscription(
  account: AccountRow,
  endpoint: string,
  options: {
    readonly id?: string;
    readonly p256dh?: string;
    readonly auth?: string;
    readonly createdAt?: string;
  } = {},
): Promise<PushSubscriptionRow> {
  return insertPushSubscription(TEST_DB, {
    id: options.id ?? crypto.randomUUID(),
    accountId: account.id,
    endpoint,
    p256dh: options.p256dh ?? 'p256dh-value',
    auth: options.auth ?? 'auth-value',
    createdAt: options.createdAt ?? '2026-12-11T10:00:00.000Z',
  });
}

export interface PushFetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

/** Capture every fetch the fan-out makes without touching a real push service. */
export function stubPushFetch(
  handler: (call: PushFetchCall) => Response | Promise<Response>,
): PushFetchCall[] {
  const calls: PushFetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : input.toString();
      const call: PushFetchCall = { url, init: init ?? {} };
      calls.push(call);
      return handler(call);
    },
  );
  return calls;
}

export function headerValue(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

export function base64UrlJson(value: string): unknown {
  const bytes = base64UrlToBytes(value);
  if (bytes === null) {
    throw new Error('Expected base64url input');
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
