// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ChannelsResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { archiveChannel } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
} from '../helpers';
import {
  adminFixture,
  createFixtureChannel,
  memberFixture,
  TEST_DB,
} from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/channels', () => {
  it('requires a session', async () => {
    const response = await requestApi('/api/channels');
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('lets a member read every channel with archived ones last', async () => {
    const member = await memberFixture();
    const admin = await adminFixture();

    const third = await createFixtureChannel(admin.account.id, {
      name: 'third',
      position: 3,
    });
    const first = await createFixtureChannel(admin.account.id, {
      name: 'first',
      position: 1,
    });
    const second = await createFixtureChannel(admin.account.id, {
      name: 'second',
      position: 2,
    });

    await archiveChannel(TEST_DB, first.id, '2026-12-11T11:00:00.000Z');

    const response = await requestApi('/api/channels', {
      cookie: member.cookie,
    });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expectNoCors(response);

    const body = await readJson<ChannelsResponse>(response);
    expect(body.channels.map((channel) => channel.name)).toEqual([
      'second',
      'third',
      'first',
    ]);
    expect(body.channels).toEqual([
      { id: second.id, name: 'second', topic: null, position: 2, archivedAt: null },
      { id: third.id, name: 'third', topic: null, position: 3, archivedAt: null },
      {
        id: first.id,
        name: 'first',
        topic: null,
        position: 1,
        archivedAt: '2026-12-11T11:00:00.000Z',
      },
    ]);

    for (const channel of body.channels) {
      expect(Object.keys(channel).sort()).toEqual([
        'archivedAt',
        'id',
        'name',
        'position',
        'topic',
      ]);
    }
  });

  it('returns an empty list when no channel exists', async () => {
    const member = await memberFixture();
    const response = await requestApi('/api/channels', {
      cookie: member.cookie,
    });
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ channels: [] });
  });
});
