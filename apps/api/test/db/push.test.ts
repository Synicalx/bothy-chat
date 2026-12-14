// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  countPushSubscriptions,
  deletePushSubscription,
  deletePushSubscriptionsForAccount,
  insertPushSubscription,
  listPushSubscriptions,
} from '../../src/db';
import {
  createTestAccount,
  resetDatabase,
  TEST_DB,
} from './helpers';

function subscription(
  id: string,
  accountId: number,
  endpoint: string,
  createdAt = '2026-12-11T10:00:00.000Z',
) {
  return {
    id,
    accountId,
    endpoint,
    p256dh: `p256dh-${id}`,
    auth: `auth-${id}`,
    createdAt,
  };
}

describe('push_subscriptions queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('inserts, lists, and counts subscriptions for one account', async () => {
    const alice = await createTestAccount();
    const bob = await createTestAccount(TEST_DB, { username: 'bob' });

    const first = await insertPushSubscription(
      TEST_DB,
      subscription('sub-1', alice.id, 'https://push.example.com/1'),
    );
    await insertPushSubscription(
      TEST_DB,
      subscription(
        'sub-2',
        alice.id,
        'https://push.example.com/2',
        '2026-12-11T11:00:00.000Z',
      ),
    );
    await insertPushSubscription(
      TEST_DB,
      subscription('sub-3', bob.id, 'https://push.example.com/3'),
    );

    expect(first).toMatchObject({
      id: 'sub-1',
      accountId: alice.id,
      endpoint: 'https://push.example.com/1',
      p256dh: 'p256dh-sub-1',
      auth: 'auth-sub-1',
      createdAt: '2026-12-11T10:00:00.000Z',
    });

    expect(
      (await listPushSubscriptions(TEST_DB, alice.id)).map((row) => row.id),
    ).toEqual(['sub-1', 'sub-2']);
    expect(await countPushSubscriptions(TEST_DB, alice.id)).toBe(2);
    expect(await countPushSubscriptions(TEST_DB, bob.id)).toBe(1);
  });

  it('enforces unique endpoints', async () => {
    const alice = await createTestAccount();
    await insertPushSubscription(
      TEST_DB,
      subscription('sub-1', alice.id, 'https://push.example.com/same'),
    );

    await expect(
      insertPushSubscription(
        TEST_DB,
        subscription('sub-2', alice.id, 'https://push.example.com/same'),
      ),
    ).rejects.toThrow();
    expect(await countPushSubscriptions(TEST_DB, alice.id)).toBe(1);
  });

  it('deletes one subscription or every subscription for an account', async () => {
    const alice = await createTestAccount();
    const bob = await createTestAccount(TEST_DB, { username: 'bob' });
    await insertPushSubscription(
      TEST_DB,
      subscription('sub-1', alice.id, 'https://push.example.com/1'),
    );
    await insertPushSubscription(
      TEST_DB,
      subscription('sub-2', alice.id, 'https://push.example.com/2'),
    );
    await insertPushSubscription(
      TEST_DB,
      subscription('sub-3', bob.id, 'https://push.example.com/3'),
    );

    expect(await deletePushSubscription(TEST_DB, 'sub-1')).toBe(true);
    expect(await deletePushSubscription(TEST_DB, 'sub-1')).toBe(false);

    expect(await deletePushSubscriptionsForAccount(TEST_DB, alice.id)).toBe(1);
    expect(await countPushSubscriptions(TEST_DB, alice.id)).toBe(0);
    expect(await countPushSubscriptions(TEST_DB, bob.id)).toBe(1);
  });
});
