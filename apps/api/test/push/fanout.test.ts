// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SendMessageRequest } from '@bothy/shared';
import { PUSH_FANOUT_MAX } from '@bothy/shared/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToBase64 } from '../../src/crypto';
import type { AccountRow, MessageRow } from '../../src/db';
import {
  getMessageById,
  getPushSubscriptionByEndpoint,
} from '../../src/db';
import type { RawEnv } from '../../src/config';
import { makeEnv, requestJson } from '../helpers';
import {
  createTestAccount,
  createTestChannel,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from '../db/helpers';
import { createSessionFor, insertSeal } from '../admin/helpers';
import { setServerState } from '../keys/helpers';
import { seedAccount, type SeededAccount } from '../auth/helpers';
import {
  addSubscription,
  generateVapidKeys,
  pushEndpoint,
  pushEnv,
  stubPushFetch,
  type TestVapidKeys,
} from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

interface MessageFixture {
  readonly sender: SeededAccount;
  readonly channelId: number;
  readonly cookie: string;
  readonly env: RawEnv;
  readonly keys: TestVapidKeys;
}

async function messageFixture(): Promise<MessageFixture> {
  const sender = await seedAccount({ username: 'alice' });
  const channel = await createTestChannel(sender.account.id);
  const session = await createSessionFor(sender.account);
  await setServerState(1, 'idle');
  await insertSeal(sender.account.id, 1);
  const keys = await generateVapidKeys();
  return {
    sender,
    channelId: channel.id,
    cookie: session.cookie,
    env: pushEnv(keys),
    keys,
  };
}

function makeCiphertext(): string {
  const bytes = new Uint8Array(64);
  crypto.getRandomValues(bytes);
  bytes[0] = 0x01;
  return bytesToBase64(bytes);
}

function messageBody(
  channelId: number,
  id: string = crypto.randomUUID(),
): SendMessageRequest {
  return {
    id,
    channelId,
    keyVersion: 1,
    ciphertext: makeCiphertext(),
  };
}

async function send(
  fixture: MessageFixture,
  body: SendMessageRequest,
  env: RawEnv = fixture.env,
): Promise<Response> {
  return requestJson('/api/messages', body, {
    cookie: fixture.cookie,
    env,
  });
}

async function activeAccount(username: string): Promise<AccountRow> {
  return createTestAccount(TEST_DB, { username });
}

describe('push fan-out after POST /api/messages', () => {
  it('sends one empty push per active subscriber except the sender', async () => {
    const fixture = await messageFixture();
    const bob = await activeAccount('bob');
    const dave = await activeAccount('dave');
    const carol = await createTestAccount(TEST_DB, {
      username: 'carol',
      status: 'disabled',
    });

    const bobEndpoint = pushEndpoint('bob');
    const daveEndpoint = pushEndpoint('dave');
    const carolEndpoint = pushEndpoint('carol');
    const senderEndpoint = pushEndpoint('alice');
    await addSubscription(bob, bobEndpoint);
    await addSubscription(dave, daveEndpoint);
    await addSubscription(carol, carolEndpoint);
    await addSubscription(fixture.sender.account, senderEndpoint);

    const calls = stubPushFetch(() => new Response(null, { status: 201 }));

    const response = await send(fixture, messageBody(fixture.channelId));

    expect(response.status).toBe(200);
    expect(calls.map((call) => call.url).sort()).toEqual(
      [bobEndpoint, daveEndpoint].sort(),
    );
    for (const call of calls) {
      expect(call.init.method).toBe('POST');
      expect(call.init.body).toBeUndefined();
      expect(new Headers(call.init.headers).get('Authorization')).toMatch(
        /^vapid t=/,
      );
      expect(new Headers(call.init.headers).get('TTL')).toBe('86400');
    }
  });

  it('does not send again for a repeated message id', async () => {
    const fixture = await messageFixture();
    const bob = await activeAccount('bob');
    await addSubscription(bob, pushEndpoint('bob'));
    const calls = stubPushFetch(() => new Response(null, { status: 201 }));
    const body = messageBody(fixture.channelId);

    const first = await send(fixture, body);
    const second = await send(fixture, body);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('deletes subscriptions that answer 404 or 410 and keeps other rows', async () => {
    const fixture = await messageFixture();
    const bob = await activeAccount('bob');
    const dave = await activeAccount('dave');
    const erin = await activeAccount('erin');
    const bobEndpoint = pushEndpoint('bob-gone');
    const daveEndpoint = pushEndpoint('dave-gone');
    const erinEndpoint = pushEndpoint('erin-ok');
    await addSubscription(bob, bobEndpoint);
    await addSubscription(dave, daveEndpoint);
    await addSubscription(erin, erinEndpoint);

    stubPushFetch((call) => {
      if (call.url === bobEndpoint) {
        return new Response(null, { status: 404 });
      }
      if (call.url === daveEndpoint) {
        return new Response(null, { status: 410 });
      }
      return new Response(null, { status: 201 });
    });

    const response = await send(fixture, messageBody(fixture.channelId));
    expect(response.status).toBe(200);

    expect(await getPushSubscriptionByEndpoint(TEST_DB, bobEndpoint)).toBeNull();
    expect(await getPushSubscriptionByEndpoint(TEST_DB, daveEndpoint)).toBeNull();
    expect(await getPushSubscriptionByEndpoint(TEST_DB, erinEndpoint)).not.toBeNull();
  });

  it('never fails the message send when the push provider fails', async () => {
    const fixture = await messageFixture();
    const bob = await activeAccount('bob');
    const endpoint = pushEndpoint('bob-network-error');
    await addSubscription(bob, endpoint);
    stubPushFetch(() => {
      throw new Error('push service unavailable');
    });
    const body = messageBody(fixture.channelId);

    const response = await send(fixture, body);

    expect(response.status).toBe(200);
    const stored: MessageRow = expectPresent(await getMessageById(TEST_DB, body.id));
    expect(stored.channelId).toBe(fixture.channelId);
    expect(await getPushSubscriptionByEndpoint(TEST_DB, endpoint)).not.toBeNull();
  });

  it('does nothing when VAPID is not configured', async () => {
    const fixture = await messageFixture();
    const bob = await activeAccount('bob');
    await addSubscription(bob, pushEndpoint('bob'));
    const calls = stubPushFetch(() => new Response(null, { status: 201 }));

    const response = await send(fixture, messageBody(fixture.channelId), makeEnv());

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it(`caps fan-out at PUSH_FANOUT_MAX (${PUSH_FANOUT_MAX}) subscriptions`, async () => {
    const fixture = await messageFixture();
    for (let index = 0; index < PUSH_FANOUT_MAX + 1; index += 1) {
      const account = await activeAccount(`subscriber-${index}`);
      await addSubscription(account, pushEndpoint(`subscriber-${index}`));
    }
    const calls = stubPushFetch(() => new Response(null, { status: 201 }));

    const response = await send(fixture, messageBody(fixture.channelId));

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(PUSH_FANOUT_MAX);
  });
});
