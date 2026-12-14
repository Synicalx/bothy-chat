// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  archiveChannel,
  createChannel,
  getChannelById,
  getChannelByName,
  listChannels,
  updateChannel,
} from '../../src/db';
import {
  createTestAccount,
  createTestChannel,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('channels queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates and looks up channels', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id);

    expect(channel).toMatchObject({
      name: 'general',
      topic: null,
      position: 0,
      createdBy: account.id,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
      archivedAt: null,
    });

    expect(await getChannelById(TEST_DB, channel.id)).toEqual(channel);
    expect(await getChannelByName(TEST_DB, 'general')).toEqual(channel);
    expect(await getChannelById(TEST_DB, 999_999)).toBeNull();
    expect(await getChannelByName(TEST_DB, 'missing')).toBeNull();
  });

  it('orders active channels by position and id', async () => {
    const account = await createTestAccount();
    await createTestChannel(account.id, TEST_DB, { name: 'third', position: 20 });
    await createTestChannel(account.id, TEST_DB, { name: 'first', position: 10 });
    await createTestChannel(account.id, TEST_DB, { name: 'second', position: 10 });

    const channels = await listChannels(TEST_DB);
    expect(channels.map((channel) => channel.name)).toEqual([
      'first',
      'second',
      'third',
    ]);

    const limited = await listChannels(TEST_DB, { limit: 2 });
    expect(limited.map((channel) => channel.name)).toEqual(['first', 'second']);
  });

  it('sorts archived channels last and excludes them by default', async () => {
    const account = await createTestAccount();
    const active = await createTestChannel(account.id, TEST_DB, {
      name: 'active',
      position: 0,
    });
    const archived = await createTestChannel(account.id, TEST_DB, {
      name: 'archived',
      position: 1,
    });

    expectPresent(
      await archiveChannel(
        TEST_DB,
        archived.id,
        '2026-12-11T11:00:00.000Z',
      ),
    );

    const activeOnly = await listChannels(TEST_DB);
    expect(activeOnly).toEqual([active]);

    const all = await listChannels(TEST_DB, { includeArchived: true });
    expect(all.map((channel) => channel.name)).toEqual(['active', 'archived']);
    expect(all[1]?.archivedAt).toBe('2026-12-11T11:00:00.000Z');
  });

  it('partially updates fields and can clear a topic', async () => {
    const account = await createTestAccount();
    const channel = await createTestChannel(account.id, TEST_DB, {
      topic: 'hello',
    });

    const renamed = expectPresent(
      await updateChannel(TEST_DB, channel.id, {
        name: 'renamed',
        updatedAt: '2026-12-11T11:00:00.000Z',
      }),
    );
    expect(renamed.name).toBe('renamed');
    expect(renamed.topic).toBe('hello');
    expect(renamed.position).toBe(0);
    expect(renamed.updatedAt).toBe('2026-12-11T11:00:00.000Z');

    const cleared = expectPresent(
      await updateChannel(TEST_DB, channel.id, {
        topic: null,
        position: 5,
        updatedAt: '2026-12-11T12:00:00.000Z',
      }),
    );
    expect(cleared.name).toBe('renamed');
    expect(cleared.topic).toBeNull();
    expect(cleared.position).toBe(5);
  });

  it('enforces unique channel names and rejects missing updates', async () => {
    const account = await createTestAccount();
    await createTestChannel(account.id);

    await expect(
      createChannel(TEST_DB, {
        name: 'general',
        topic: null,
        position: 1,
        createdBy: account.id,
        createdAt: '2026-12-11T10:00:00.000Z',
        updatedAt: '2026-12-11T10:00:00.000Z',
      }),
    ).rejects.toThrow();

    expect(
      await updateChannel(TEST_DB, 999_999, {
        updatedAt: '2026-12-11T12:00:00.000Z',
      }),
    ).toBeNull();
    expect(await archiveChannel(TEST_DB, 999_999, '2026-12-11T12:00:00.000Z')).toBeNull();
  });
});
