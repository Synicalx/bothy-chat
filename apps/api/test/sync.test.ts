// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SyncResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { bytesToBase64 } from '../src/crypto';
import {
  insertMessage,
  setSetting,
  SETTING_KEYS,
  type MessageRow,
} from '../src/db';
import { seedAccount, type SeededAccount } from './auth/helpers';
import { bytes, createTestChannel, resetDatabase } from './db/helpers';
import { expectBaseHeaders, readJson, requestApi } from './helpers';
import {
  createSessionFor,
  insertSealFor,
  setServerState,
  TEST_DB,
} from './keys/helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

interface SyncFixture {
  readonly alice: SeededAccount;
  readonly bob: SeededAccount;
  readonly channelId: number;
  readonly cookie: string;
}

async function fixture(): Promise<SyncFixture> {
  const alice = await seedAccount({ username: 'alice', role: 'admin' });
  const bob = await seedAccount({ username: 'bob' });
  const channel = await createTestChannel(alice.account.id, TEST_DB);
  const session = await createSessionFor(alice.account);
  return { alice, bob, channelId: channel.id, cookie: session.cookie };
}

async function addMessage(
  channelId: number,
  senderId: number,
  keyVersion: number,
  ciphertext: number[],
  createdAt = new Date().toISOString(),
): Promise<MessageRow> {
  return insertMessage(TEST_DB, {
    id: crypto.randomUUID(),
    channelId,
    senderId,
    keyVersion,
    ciphertext: bytes(...ciphertext),
    createdAt,
  });
}

describe('GET /api/sync', () => {
  it('requires a session', async () => {
    const response = await requestApi('/api/sync');
    expect(response.status).toBe(401);
  });

  it('returns an empty page with the current runtime fields', async () => {
    const { cookie } = await fixture();

    const response = await requestApi('/api/sync', { cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expect(await readJson<SyncResponse>(response)).toEqual({
      messages: [],
      hasMore: false,
      configVersion: 0,
      keyVersion: 0,
      rotationState: 'idle',
      grantsPending: false,
    });
  });

  it('pages by global seq and sets hasMore from the extra row', async () => {
    const { alice, channelId, cookie } = await fixture();
    await addMessage(channelId, alice.account.id, 1, [0x01, 1]);
    await addMessage(channelId, alice.account.id, 1, [0x01, 2]);
    await addMessage(channelId, alice.account.id, 1, [0x01, 3]);

    const first = await requestApi('/api/sync?since=0&limit=2', { cookie });
    const firstBody = await readJson<SyncResponse>(first);
    expect(firstBody.messages.map((message) => message.seq)).toEqual([1, 2]);
    expect(firstBody.hasMore).toBe(true);

    const second = await requestApi('/api/sync?since=2&limit=2', { cookie });
    const secondBody = await readJson<SyncResponse>(second);
    expect(secondBody.messages.map((message) => message.seq)).toEqual([3]);
    expect(secondBody.hasMore).toBe(false);

    const defaulted = await requestApi('/api/sync?since=1', { cookie });
    const defaultedBody = await readJson<SyncResponse>(defaulted);
    expect(defaultedBody.messages.map((message) => message.seq)).toEqual([2, 3]);
    expect(defaultedBody.hasMore).toBe(false);
  });

  it('maps ciphertext blobs to standard base64', async () => {
    const { alice, channelId, cookie } = await fixture();
    await addMessage(channelId, alice.account.id, 1, [0x01, 0x02, 0x03]);

    const response = await requestApi('/api/sync', { cookie });
    const body = await readJson<SyncResponse>(response);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.ciphertext).toBe(
      bytesToBase64(new Uint8Array([0x01, 0x02, 0x03])),
    );
    expect(body.messages[0]?.ciphertext).toBe('AQID');
  });

  it('returns the current config version, key version, and rotation state', async () => {
    const { cookie } = await fixture();
    await setSetting(TEST_DB, SETTING_KEYS.serverConfigVersion, '12');
    await setServerState(3, 'granting');

    const response = await requestApi('/api/sync', { cookie });
    const body = await readJson<SyncResponse>(response);
    expect(body.configVersion).toBe(12);
    expect(body.keyVersion).toBe(3);
    expect(body.rotationState).toBe('granting');
  });

  it('reports grantsPending only when an active member misses a held version', async () => {
    const { alice, bob, cookie } = await fixture();
    await setServerState(1, 'idle');
    await insertSealFor(alice.account.id, 1);

    const pending = await requestApi('/api/sync', { cookie });
    expect((await readJson<SyncResponse>(pending)).grantsPending).toBe(true);

    await insertSealFor(bob.account.id, 1);
    const covered = await requestApi('/api/sync', { cookie });
    expect((await readJson<SyncResponse>(covered)).grantsPending).toBe(false);
  });

  it('ignores versions held only by disabled accounts', async () => {
    const alice = await seedAccount({ username: 'alice', role: 'admin' });
    const dave = await seedAccount({ username: 'dave', status: 'disabled' });
    const session = await createSessionFor(alice.account);
    await setServerState(2, 'idle');
    await insertSealFor(alice.account.id, 1);
    await insertSealFor(dave.account.id, 2);

    const response = await requestApi('/api/sync', {
      cookie: session.cookie,
    });
    expect((await readJson<SyncResponse>(response)).grantsPending).toBe(false);
  });

  it('rejects invalid or unknown query parameters before database access', async () => {
    const { cookie } = await fixture();

    const paths = [
      '/api/sync?limit=0',
      '/api/sync?limit=101',
      '/api/sync?limit=abc',
      '/api/sync?limit=1.5',
      '/api/sync?since=-1',
      '/api/sync?since=abc',
      '/api/sync?since=99999999999999999999',
      '/api/sync?foo=1',
      '/api/sync?since=1&since=2',
    ];

    for (const path of paths) {
      const response = await requestApi(path, { cookie });
      expect(response.status, path).toBe(400);
      expect(await readJson(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }
  });
});
