// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getMessageById,
  getMessageBySeq,
  insertMessage,
  listMessagesSince,
} from '../../src/db';
import {
  bytes,
  bytesOf,
  createTestAccount,
  createTestChannel,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('messages queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('inserts messages, returns camelCase rows, and round-trips the blob', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id);

    const message = await insertMessage(TEST_DB, {
      id: 'message-1',
      channelId: channel.id,
      senderId: account.id,
      keyVersion: 1,
      ciphertext: bytes(1, 2, 3, 4),
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    expect(message).toMatchObject({
      id: 'message-1',
      channelId: channel.id,
      senderId: account.id,
      keyVersion: 1,
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    expect(message.seq).toBeGreaterThan(0);
    expect(bytesOf(message.ciphertext)).toEqual([1, 2, 3, 4]);

    expect(await getMessageById(TEST_DB, 'message-1')).toEqual(message);
    expect(await getMessageBySeq(TEST_DB, message.seq)).toEqual(message);
    expect(await getMessageById(TEST_DB, 'missing')).toBeNull();
    expect(await getMessageBySeq(TEST_DB, 999_999)).toBeNull();
  });

  it('lists messages after a global seq cursor in ascending order', async () => {
    const account = await createTestAccount();
    const general = await createTestChannel(account.id);
    const random = await createTestChannel(account.id, TEST_DB, {
      name: 'random',
      position: 1,
    });

    const first = await insertMessage(TEST_DB, {
      id: 'm1',
      channelId: general.id,
      senderId: account.id,
      keyVersion: 1,
      ciphertext: bytes(1),
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    const second = await insertMessage(TEST_DB, {
      id: 'm2',
      channelId: random.id,
      senderId: account.id,
      keyVersion: 1,
      ciphertext: bytes(2),
      createdAt: '2026-12-11T12:00:01.000Z',
    });
    const third = await insertMessage(TEST_DB, {
      id: 'm3',
      channelId: general.id,
      senderId: account.id,
      keyVersion: 2,
      ciphertext: bytes(3),
      createdAt: '2026-12-11T12:00:02.000Z',
    });

    expect(
      (await listMessagesSince(TEST_DB, 0)).map((message) => message.id),
    ).toEqual(['m1', 'm2', 'm3']);
    expect(
      (await listMessagesSince(TEST_DB, first.seq)).map((message) => message.id),
    ).toEqual(['m2', 'm3']);
    expect(
      (await listMessagesSince(TEST_DB, second.seq)).map((message) => message.id),
    ).toEqual(['m3']);
    expect(await listMessagesSince(TEST_DB, third.seq)).toEqual([]);

    expect(
      (
        await listMessagesSince(TEST_DB, 0, { channelId: general.id })
      ).map((message) => message.id),
    ).toEqual(['m1', 'm3']);

    expect(
      (
        await listMessagesSince(TEST_DB, 0, { channelId: random.id, limit: 1 })
      ).map((message) => message.id),
    ).toEqual(['m2']);
  });

  it('rejects duplicate client message ids', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id);
    const input = {
      id: 'duplicate',
      channelId: channel.id,
      senderId: account.id,
      keyVersion: 1,
      ciphertext: bytes(1),
      createdAt: '2026-12-11T12:00:00.000Z',
    };

    await insertMessage(TEST_DB, input);
    await expect(insertMessage(TEST_DB, input)).rejects.toThrow();
    expect(await listMessagesSince(TEST_DB, 0)).toHaveLength(1);
  });

  it('returns a row from a second insert so seq advances', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id);

    const first = expectPresent(
      await insertMessage(TEST_DB, {
        id: 'a',
        channelId: channel.id,
        senderId: account.id,
        keyVersion: 1,
        ciphertext: bytes(1),
        createdAt: '2026-12-11T12:00:00.000Z',
      }),
    );
    const second = expectPresent(
      await insertMessage(TEST_DB, {
        id: 'b',
        channelId: channel.id,
        senderId: account.id,
        keyVersion: 1,
        ciphertext: bytes(2),
        createdAt: '2026-12-11T12:00:01.000Z',
      }),
    );

    expect(second.seq).toBe(first.seq + 1);
  });
});
