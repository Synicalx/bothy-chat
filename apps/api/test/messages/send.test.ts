// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SendMessageRequest, SendMessageResponse } from '@bothy/shared';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { base64ToBytes, bytesToBase64 } from '../../src/crypto';
import { getMessageById } from '../../src/db';
import { seedAccount, type SeededAccount } from '../auth/helpers';
import {
  createTestChannel,
  expectPresent,
  resetDatabase,
} from '../db/helpers';
import {
  expectBaseHeaders,
  readJson,
  requestApi,
  requestJson,
} from '../helpers';
import { createSessionFor, insertSeal } from '../admin/helpers';
import { setServerState, TEST_DB } from '../keys/helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

interface MessageFixture {
  readonly seeded: SeededAccount;
  readonly channelId: number;
  readonly cookie: string;
}

async function fixture(username = 'alice'): Promise<MessageFixture> {
  const seeded = await seedAccount({ username });
  const channel = await createTestChannel(seeded.account.id);
  const session = await createSessionFor(seeded.account);
  await setServerState(1, 'idle');
  await insertSeal(seeded.account.id, 1);
  return { seeded, channelId: channel.id, cookie: session.cookie };
}

/** A shape-valid `0x01` blob. Random bytes; the server never decrypts it. */
function makeCiphertext(length = 64, versionByte = 0x01): string {
  const value = new Uint8Array(length);
  // getRandomValues caps a single call at 64KB, so fill in chunks.
  const chunk = 0x8000;
  for (let offset = 0; offset < length; offset += chunk) {
    crypto.getRandomValues(
      value.subarray(offset, Math.min(offset + chunk, length)),
    );
  }
  if (length > 0) {
    value[0] = versionByte;
  }
  return bytesToBase64(value);
}

function messageBody(
  channelId: number,
  overrides: Partial<SendMessageRequest> = {},
): SendMessageRequest {
  return {
    id: crypto.randomUUID(),
    channelId,
    keyVersion: 1,
    ciphertext: makeCiphertext(),
    ...overrides,
  };
}

async function messageCount(): Promise<number> {
  const row = await TEST_DB.prepare(
    'SELECT COUNT(*) AS count FROM messages',
  ).first<{ count: number }>();
  return row?.count ?? 0;
}

async function archive(channelId: number): Promise<void> {
  await TEST_DB.prepare('UPDATE channels SET archived_at = ? WHERE id = ?')
    .bind('2026-12-11T12:00:00.000Z', channelId)
    .run();
}

function storedBytes(value: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(value));
}

describe('POST /api/messages', () => {
  it('requires a session', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const channel = await createTestChannel(seeded.account.id);

    const response = await requestJson(
      '/api/messages',
      messageBody(channel.id),
    );

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('stores a member message and stamps the sender from the session', async () => {
    const { seeded, channelId, cookie } = await fixture();
    const body = messageBody(channelId);

    const response = await requestJson('/api/messages', body, { cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);

    const sent = await readJson<SendMessageResponse>(response);
    expect(sent.seq).toBeGreaterThan(0);
    expect(sent.keyVersion).toBe(1);
    expect(Number.isNaN(Date.parse(sent.createdAt))).toBe(false);

    const stored = expectPresent(await getMessageById(TEST_DB, body.id));
    expect(stored.seq).toBe(sent.seq);
    expect(stored.channelId).toBe(channelId);
    expect(stored.senderId).toBe(seeded.account.id);
    expect(stored.keyVersion).toBe(1);
    expect(stored.createdAt).toBe(sent.createdAt);
    expect(storedBytes(stored.ciphertext)).toEqual(
      Array.from(expectPresent(base64ToBytes(body.ciphertext))),
    );
    expect(await messageCount()).toBe(1);
  });

  it('exposes only POST and rejects a non-JSON content type', async () => {
    const { channelId, cookie } = await fixture();

    const wrongMethod = await requestApi('/api/messages', { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get('Allow')).toBe('POST');

    const wrongType = await requestJson(
      '/api/messages',
      messageBody(channelId),
      { cookie, headers: { 'Content-Type': 'text/plain' } },
    );
    expect(wrongType.status).toBe(415);
    expect(await readJson(wrongType)).toEqual({
      error: { code: 'unsupported_media_type', message: 'Unsupported media type' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('rejects malformed ids, channels, versions, base64, and framing', async () => {
    const { channelId, cookie } = await fixture();

    const bodies: readonly unknown[] = [
      { ...messageBody(channelId), id: 'not-a-uuid' },
      { ...messageBody(channelId), channelId: 0 },
      { ...messageBody(channelId), channelId: 1.5 },
      { ...messageBody(channelId), channelId: '1' },
      { ...messageBody(channelId), keyVersion: 0 },
      { ...messageBody(channelId), keyVersion: -1 },
      { ...messageBody(channelId), ciphertext: 'not base64!' },
      { ...messageBody(channelId), ciphertext: '' },
      { ...messageBody(channelId), ciphertext: makeCiphertext(40) },
      { ...messageBody(channelId), ciphertext: makeCiphertext(41, 0x02) },
      { ...messageBody(channelId), senderId: 1 },
      { ...messageBody(channelId), extra: true },
      { id: crypto.randomUUID(), channelId, keyVersion: 1 },
    ];

    for (const body of bodies) {
      const response = await requestJson('/api/messages', body, { cookie });
      expect(response.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(await readJson(response)).toMatchObject({
        error: { code: 'bad_request' },
      });
    }

    expect(await messageCount()).toBe(0);
  });

  it('returns payload_too_large for a decoded ciphertext over 64KB', async () => {
    const { channelId, cookie } = await fixture();

    const response = await requestJson(
      '/api/messages',
      messageBody(channelId, {
        ciphertext: makeCiphertext(MAX_MESSAGE_CIPHERTEXT_BYTES + 1),
      }),
      { cookie },
    );

    expect(response.status).toBe(413);
    expect(await readJson(response)).toEqual({
      error: { code: 'payload_too_large', message: 'Payload too large' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('accepts a ciphertext exactly at the 64KB cap', async () => {
    const { channelId, cookie } = await fixture();

    const response = await requestJson(
      '/api/messages',
      messageBody(channelId, {
        ciphertext: makeCiphertext(MAX_MESSAGE_CIPHERTEXT_BYTES),
      }),
      { cookie },
    );

    expect(response.status).toBe(200);
    expect(await messageCount()).toBe(1);
  });

  it('returns not_found for an unknown channel', async () => {
    const { cookie } = await fixture();

    const response = await requestJson(
      '/api/messages',
      messageBody(999_999),
      { cookie },
    );

    expect(response.status).toBe(404);
    expect(await readJson(response)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('refuses an archived channel', async () => {
    const { channelId, cookie } = await fixture();
    await archive(channelId);

    const response = await requestJson(
      '/api/messages',
      messageBody(channelId),
      { cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      error: { code: 'channel_archived', message: 'Channel is archived' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('refuses every send while rotation is pending', async () => {
    const { seeded, channelId, cookie } = await fixture();
    await setServerState(1, 'pending');

    const response = await requestJson(
      '/api/messages',
      messageBody(channelId, { keyVersion: 1 }),
      { cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      error: {
        code: 'key_rotation_required',
        message: 'The key version is not current. Refetch and retry',
      },
    });
    expect(await messageCount()).toBe(0);

    // The caller still holds the current version; pending alone blocks the send.
    const seal = await TEST_DB.prepare(
      'SELECT key_version AS keyVersion FROM server_keys WHERE account_id = ?',
    )
      .bind(seeded.account.id)
      .first<{ keyVersion: number }>();
    expect(seal?.keyVersion).toBe(1);
  });

  it('refuses a key version that is not current', async () => {
    const { seeded, channelId, cookie } = await fixture();
    await setServerState(2, 'idle');
    await insertSeal(seeded.account.id, 2);

    const response = await requestJson(
      '/api/messages',
      messageBody(channelId, { keyVersion: 1 }),
      { cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'key_rotation_required' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('refuses a sender with no seal for the current version', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const channel = await createTestChannel(seeded.account.id);
    const session = await createSessionFor(seeded.account);
    await setServerState(1, 'idle');

    const response = await requestJson(
      '/api/messages',
      messageBody(channel.id, { keyVersion: 1 }),
      { cookie: session.cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'key_rotation_required' },
    });
    expect(await messageCount()).toBe(0);
  });

  it('is idempotent on id and does not insert a second row', async () => {
    const { channelId, cookie } = await fixture();
    const body = messageBody(channelId);

    const first = await requestJson('/api/messages', body, { cookie });
    const second = await requestJson('/api/messages', body, { cookie });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await readJson<SendMessageResponse>(second)).toEqual(
      await readJson<SendMessageResponse>(first),
    );
    expect(await messageCount()).toBe(1);
  });

  it('returns the existing row to a retry after the server version changed', async () => {
    const { channelId, cookie } = await fixture();
    const body = messageBody(channelId);

    const first = await requestJson('/api/messages', body, { cookie });
    const sent = await readJson<SendMessageResponse>(first);

    // No newer seal exists, so a non-idempotent path would answer
    // key_rotation_required. The retry must still return the stored row.
    await setServerState(2, 'idle');
    const retry = await requestJson('/api/messages', body, { cookie });

    expect(retry.status).toBe(200);
    expect(await readJson<SendMessageResponse>(retry)).toEqual(sent);
    expect(await messageCount()).toBe(1);
  });

  it('returns the existing row when a different sender reuses the id', async () => {
    const alice = await fixture('alice');
    const bob = await seedAccount({ username: 'bob' });
    const bobSession = await createSessionFor(bob.account);

    const body = messageBody(alice.channelId);
    const first = await requestJson('/api/messages', body, {
      cookie: alice.cookie,
    });
    const firstBody = await readJson<SendMessageResponse>(first);

    // Bob holds no seal, so only the idempotency check can answer 200 here.
    const reused = await requestJson('/api/messages', body, {
      cookie: bobSession.cookie,
    });
    expect(reused.status).toBe(200);
    expect(await readJson<SendMessageResponse>(reused)).toEqual(firstBody);

    const stored = expectPresent(await getMessageById(TEST_DB, body.id));
    expect(stored.senderId).toBe(alice.seeded.account.id);
    expect(await messageCount()).toBe(1);
  });

  it('limits sends to 60 per minute per account', async () => {
    const { channelId, cookie } = await fixture();
    const body = messageBody(channelId);

    for (let index = 0; index < 60; index += 1) {
      const response = await requestJson('/api/messages', body, { cookie });
      expect(response.status, String(index)).toBe(200);
    }

    const limited = await requestJson('/api/messages', body, { cookie });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await messageCount()).toBe(1);
  });
});
