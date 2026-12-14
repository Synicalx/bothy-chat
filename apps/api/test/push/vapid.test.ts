// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { VAPID_TOKEN_TTL_SECONDS } from '@bothy/shared/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { base64UrlToBytes, bytesToBase64Url } from '../../src/crypto';
import type { PushSubscriptionRow } from '../../src/db';
import { parseConfig } from '../../src/config';
import {
  buildVapidJwt,
  createVapidSigner,
  sendPush,
} from '../../src/push/vapid';
import {
  addSubscription,
  base64UrlJson,
  generateVapidKeys,
  headerValue,
  pushEnv,
  pushEndpoint,
  stubPushFetch,
  TEST_DB,
} from './helpers';
import { resetDatabase, expectPresent, createTestAccount } from '../db/helpers';
import { makeEnv } from '../helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function requiredBytes(value: string | null): Uint8Array {
  const bytes = value === null ? null : base64UrlToBytes(value);
  if (bytes === null) {
    throw new Error('Expected base64url bytes');
  }
  return bytes;
}

interface DecodedJwtPayload {
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly sub?: unknown;
}

describe('createVapidSigner', () => {
  it('returns null when either key is absent or malformed', async () => {
    expect(await createVapidSigner(parseConfig(makeEnv()))).toBeNull();

    const base = parseConfig(makeEnv());
    const keys = await generateVapidKeys();
    expect(
      await createVapidSigner({
        ...base,
        vapidPublicKey: 'AAAA',
        vapidPrivateKey: keys.privateKey,
        pushEnabled: true,
      }),
    ).toBeNull();
    expect(
      await createVapidSigner({
        ...base,
        vapidPublicKey: keys.publicKey,
        vapidPrivateKey: 'AAAA',
        pushEnabled: true,
      }),
    ).toBeNull();

    const wrongPrefix = new Uint8Array(65);
    wrongPrefix[0] = 0x05;
    expect(
      await createVapidSigner({
        ...base,
        vapidPublicKey: bytesToBase64Url(wrongPrefix),
        vapidPrivateKey: keys.privateKey,
        pushEnabled: true,
      }),
    ).toBeNull();
  });

  it('accepts the web-push key encoding and normalizes the public key', async () => {
    const keys = await generateVapidKeys();
    const signer = await createVapidSigner(parseConfig(pushEnv(keys)));

    expect(signer).not.toBeNull();
    expect(signer?.publicKey).toBe(keys.publicKey);
  });
});

describe('buildVapidJwt', () => {
  it('builds an ES256 JWT bound to the endpoint origin and subject', async () => {
    const keys = await generateVapidKeys();
    const config = parseConfig(
      pushEnv(keys, { VAPID_SUBJECT: 'mailto:admin@example.com' }),
    );
    const signer = expectPresent(await createVapidSigner(config));
    const endpoint = pushEndpoint('jwt-device');
    const now = new Date('2026-12-11T12:00:00.000Z');

    const jwt = await buildVapidJwt(signer, endpoint, now);
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const headerPart = parts[0] ?? '';
    const payloadPart = parts[1] ?? '';
    const signaturePart = parts[2] ?? '';

    expect(base64UrlJson(headerPart)).toEqual({ typ: 'JWT', alg: 'ES256' });

    const payload = base64UrlJson(payloadPart) as DecodedJwtPayload;
    expect(payload.aud).toBe(new URL(endpoint).origin);
    expect(payload.sub).toBe('mailto:admin@example.com');
    expect(payload.exp).toBe(
      Math.floor(now.getTime() / 1_000) + VAPID_TOKEN_TTL_SECONDS,
    );

    const publicBytes = requiredBytes(keys.publicKey);
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        x: bytesToBase64Url(publicBytes.subarray(1, 33)),
        y: bytesToBase64Url(publicBytes.subarray(33, 65)),
      },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const signature = requiredBytes(signaturePart);
    expect(signature).toHaveLength(64);
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        signature,
        new TextEncoder().encode(`${headerPart}.${payloadPart}`),
      ),
    ).toBe(true);
  });
});

describe('sendPush', () => {
  function subscription(endpoint: string): PushSubscriptionRow {
    return {
      id: crypto.randomUUID(),
      accountId: 1,
      endpoint,
      p256dh: 'p256dh-value',
      auth: 'auth-value',
      createdAt: '2026-12-11T10:00:00.000Z',
    };
  }

  async function signerForTests() {
    const keys = await generateVapidKeys();
    const config = parseConfig(pushEnv(keys));
    return {
      keys,
      signer: expectPresent(await createVapidSigner(config)),
    };
  }

  it('posts an empty request with the VAPID authorization and push headers', async () => {
    await resetDatabase(TEST_DB);
    const { keys, signer } = await signerForTests();
    const row = subscription(pushEndpoint('delivery-device'));
    const calls = stubPushFetch(() => new Response(null, { status: 201 }));
    const now = new Date('2026-12-11T12:00:00.000Z');

    const result = await sendPush(TEST_DB, signer, row, now);

    expect(result).toBe('sent');
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) {
      throw new Error('Expected one push fetch');
    }
    expect(call.url).toBe(row.endpoint);
    expect(call.init.method).toBe('POST');
    expect(call.init.body).toBeUndefined();
    expect(call.init.redirect).toBe('error');
    expect(call.init.signal).toBeDefined();

    expect(headerValue(call.init, 'TTL')).toBe('86400');
    expect(headerValue(call.init, 'Urgency')).toBe('normal');

    const authorization = headerValue(call.init, 'Authorization');
    expect(authorization).not.toBeNull();
    expect(authorization).toMatch(/^vapid t=[^,]+, k=[A-Za-z0-9_-]+$/);
    expect(authorization).toContain(`k=${keys.publicKey}`);

    const jwt = authorization?.replace(/^vapid t=/, '').split(', k=')[0] ?? '';
    const parts = jwt.split('.');
    expect(base64UrlJson(parts[0] ?? '')).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('deletes the row when the push service reports 404 or 410', async () => {
    for (const status of [404, 410]) {
      await resetDatabase(TEST_DB);
      const { signer } = await signerForTests();
      const endpoint = pushEndpoint(`gone-${status}`);
      const account = await createTestAccount(TEST_DB, { username: 'alice' });
      const row = await addSubscription(account, endpoint);
      stubPushFetch(() => new Response(null, { status }));

      const result = await sendPush(
        TEST_DB,
        signer,
        { ...row, endpoint },
        new Date('2026-12-11T12:00:00.000Z'),
      );

      expect(result, String(status)).toBe('gone');
      const remaining = await TEST_DB.prepare(
        'SELECT id FROM push_subscriptions WHERE id = ?',
      )
        .bind(row.id)
        .first();
      expect(remaining).toBeNull();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the row on other provider failures and network errors', async () => {
    await resetDatabase(TEST_DB);
    const { signer } = await signerForTests();
    const endpoint = pushEndpoint('temporary-failure');
    const account = await createTestAccount(TEST_DB, { username: 'alice' });
    const row = await addSubscription(account, endpoint);
    stubPushFetch(() => new Response(null, { status: 500 }));

    expect(
      await sendPush(
        TEST_DB,
        signer,
        { ...row, endpoint },
        new Date('2026-12-11T12:00:00.000Z'),
      ),
    ).toBe('failed');

    vi.unstubAllGlobals();
    stubPushFetch(() => {
      throw new Error('network down');
    });

    expect(
      await sendPush(
        TEST_DB,
        signer,
        { ...row, endpoint },
        new Date('2026-12-11T12:00:00.000Z'),
      ),
    ).toBe('failed');

    const remaining = await TEST_DB.prepare(
      'SELECT id FROM push_subscriptions WHERE id = ?',
    )
      .bind(row.id)
      .first();
    expect(remaining).not.toBeNull();
  });
});
