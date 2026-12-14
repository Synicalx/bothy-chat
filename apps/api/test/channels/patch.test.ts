// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ChannelsResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  archiveChannel,
  getChannelById,
  SETTING_KEYS,
  setSetting,
} from '../../src/db';
import { resetDatabase } from '../db/helpers';
import { readJson, requestApi } from '../helpers';
import {
  expectNoContentHeaders,
  jsonMutation,
} from '../admin/helpers';
import {
  adminFixture,
  auditRows,
  configVersion,
  createFixtureChannel,
  memberFixture,
  TEST_DB,
} from './helpers';

function patchChannel(
  id: number,
  body: unknown,
  options: { readonly cookie?: string; readonly headers?: Record<string, string> } = {},
): Promise<Response> {
  return jsonMutation(`/api/channels/${id}`, body, {
    method: 'PATCH',
    ...options,
  });
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('PATCH /api/channels/:id', () => {
  it('requires an admin session', async () => {
    const admin = await adminFixture();
    const channel = await createFixtureChannel(admin.account.id);

    const anonymous = await patchChannel(channel.id, { name: 'renamed' });
    expect(anonymous.status).toBe(401);

    const member = await memberFixture();
    const response = await patchChannel(
      channel.id,
      { name: 'renamed' },
      { cookie: member.cookie },
    );
    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'role_required', message: 'Admin role required' },
    });
    expect((await getChannelById(TEST_DB, channel.id))?.name).toBe('general');
  });

  it('returns not_found for an unknown id and bad_request for a malformed id', async () => {
    const admin = await adminFixture();

    const unknown = await patchChannel(
      999_999,
      { name: 'renamed' },
      { cookie: admin.cookie },
    );
    expect(unknown.status).toBe(404);
    expect(await readJson(unknown)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });

    const malformed = await patchChannel(Number.NaN, { name: 'renamed' }, {
      cookie: admin.cookie,
    });
    expect(malformed.status).toBe(400);
  });

  it('renames, trims the topic, clears it, and moves the position', async () => {
    const admin = await adminFixture();
    const channel = await createFixtureChannel(admin.account.id, {
      name: 'general',
      topic: 'hello',
      position: 2,
    });

    const renamed = await patchChannel(
      channel.id,
      { name: '  Renamed  ', topic: '  New topic  ' },
      { cookie: admin.cookie },
    );
    expectNoContentHeaders(renamed);

    let row = await getChannelById(TEST_DB, channel.id);
    expect(row?.name).toBe('renamed');
    expect(row?.topic).toBe('New topic');

    const nullTopic = await patchChannel(
      channel.id,
      { topic: null },
      { cookie: admin.cookie },
    );
    expect(nullTopic.status).toBe(204);
    expect((await getChannelById(TEST_DB, channel.id))?.topic).toBeNull();

    await patchChannel(channel.id, { topic: 'again' }, { cookie: admin.cookie });
    const emptyTopic = await patchChannel(
      channel.id,
      { topic: '' },
      { cookie: admin.cookie },
    );
    expect(emptyTopic.status).toBe(204);
    expect((await getChannelById(TEST_DB, channel.id))?.topic).toBeNull();

    const moved = await patchChannel(
      channel.id,
      { position: 7 },
      { cookie: admin.cookie },
    );
    expect(moved.status).toBe(204);
    row = await getChannelById(TEST_DB, channel.id);
    expect(row?.position).toBe(7);
    expect(row?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('archives, keeps the first archive timestamp, and unarchives', async () => {
    const admin = await adminFixture();
    const channel = await createFixtureChannel(admin.account.id);

    const archived = await patchChannel(
      channel.id,
      { archived: true },
      { cookie: admin.cookie },
    );
    expect(archived.status).toBe(204);

    const first = await getChannelById(TEST_DB, channel.id);
    expect(first?.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Archiving an already archived channel does not move the timestamp.
    await setSetting(TEST_DB, SETTING_KEYS.serverConfigVersion, '1');
    const again = await patchChannel(
      channel.id,
      { archived: true },
      { cookie: admin.cookie },
    );
    expect(again.status).toBe(204);
    expect((await getChannelById(TEST_DB, channel.id))?.archivedAt).toBe(
      first?.archivedAt,
    );

    const unarchived = await patchChannel(
      channel.id,
      { archived: false },
      { cookie: admin.cookie },
    );
    expect(unarchived.status).toBe(204);
    expect((await getChannelById(TEST_DB, channel.id))?.archivedAt).toBeNull();
  });

  it('still returns an archived channel from GET /api/channels', async () => {
    const admin = await adminFixture();
    const active = await createFixtureChannel(admin.account.id, {
      name: 'active',
      position: 1,
    });
    const archived = await createFixtureChannel(admin.account.id, {
      name: 'archived',
      position: 2,
    });
    await archiveChannel(TEST_DB, archived.id, '2026-12-11T11:00:00.000Z');

    const response = await requestApi('/api/channels', {
      cookie: admin.cookie,
    });
    expect(response.status).toBe(200);

    const body = await readJson<ChannelsResponse>(response);
    expect(body.channels.map((channel) => channel.id)).toEqual([
      active.id,
      archived.id,
    ]);
    expect(body.channels[1]?.archivedAt).toBe('2026-12-11T11:00:00.000Z');
  });

  it('rejects a duplicate rename but allows keeping the current name', async () => {
    const admin = await adminFixture();
    const first = await createFixtureChannel(admin.account.id, {
      name: 'first',
      position: 1,
    });
    const second = await createFixtureChannel(admin.account.id, {
      name: 'second',
      position: 2,
    });

    const duplicate = await patchChannel(
      second.id,
      { name: 'First' },
      { cookie: admin.cookie },
    );
    expect(duplicate.status).toBe(409);
    expect(await readJson(duplicate)).toEqual({
      error: { code: 'conflict', message: 'Conflict' },
    });

    const sameName = await patchChannel(
      first.id,
      { name: 'first', topic: 'kept' },
      { cookie: admin.cookie },
    );
    expect(sameName.status).toBe(204);
    expect((await getChannelById(TEST_DB, first.id))?.topic).toBe('kept');
  });

  it('writes an audit row and bumps config version', async () => {
    const admin = await adminFixture();
    const channel = await createFixtureChannel(admin.account.id);
    await setSetting(TEST_DB, SETTING_KEYS.serverConfigVersion, '10');

    const response = await patchChannel(
      channel.id,
      { name: 'renamed' },
      {
        cookie: admin.cookie,
        headers: { 'CF-Connecting-IP': '198.51.100.8' },
      },
    );
    expect(response.status).toBe(204);
    expectNoContentHeaders(response);

    expect(await auditRows()).toEqual([
      {
        accountId: admin.account.id,
        action: 'channel.patch',
        target: String(channel.id),
        ip: '198.51.100.8',
      },
    ]);
    expect(await configVersion()).toBe(11);
  });

  it('rejects an empty body, unknown fields, and invalid values', async () => {
    const admin = await adminFixture();
    const channel = await createFixtureChannel(admin.account.id);

    const invalidBodies: ReadonlyArray<Record<string, unknown>> = [
      {},
      { name: 'bad_name' },
      { name: 'x'.repeat(33) },
      { position: -1 },
      { position: 1.5 },
      { position: '2' },
      { position: Number.MAX_SAFE_INTEGER + 1 },
      { archived: 'true' },
      { archived: 1 },
      { topic: 'x'.repeat(201) },
      { topic: 5 },
      { name: 'ok', extra: true },
    ];

    for (const body of invalidBodies) {
      const response = await patchChannel(channel.id, body, {
        cookie: admin.cookie,
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await readJson(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }

    const row = await getChannelById(TEST_DB, channel.id);
    expect(row).toEqual(channel);
    expect(await auditRows()).toEqual([]);
  });
});
