// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { CreateChannelResponse } from '@bothy/shared';
import {
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_TOPIC_MAX_LENGTH,
} from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { getChannelById, SETTING_KEYS, setSetting } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
} from '../helpers';
import { jsonMutation } from '../admin/helpers';
import {
  adminFixture,
  auditRows,
  configVersion,
  memberFixture,
  TEST_DB,
} from './helpers';

interface ChannelRowShape {
  readonly id: number;
  readonly name: string;
  readonly topic: string | null;
  readonly position: number;
  readonly created_by: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

async function channelRows(): Promise<ChannelRowShape[]> {
  const result = await TEST_DB.prepare(
    `SELECT id, name, topic, position, created_by, created_at, updated_at, archived_at
     FROM channels ORDER BY id ASC`,
  ).all<ChannelRowShape>();
  return result.results;
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('POST /api/channels', () => {
  it('requires an admin session', async () => {
    const anonymous = await jsonMutation('/api/channels', { name: 'general' });
    expect(anonymous.status).toBe(401);
    expect(await readJson(anonymous)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });

    const member = await memberFixture();
    const response = await jsonMutation(
      '/api/channels',
      { name: 'general' },
      { cookie: member.cookie },
    );
    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'role_required', message: 'Admin role required' },
    });
    expect(await channelRows()).toEqual([]);
  });

  it('creates a lowercase channel at the next position without a step-up code', async () => {
    const admin = await adminFixture();
    // The seeded admin has TOTP enabled; channels never require X-TOTP-Code.
    expect(admin.account.totpEnabled).toBe(1);
    const before = Date.now();

    const response = await jsonMutation(
      '/api/channels',
      { name: '  Gen-Eral  ', topic: '  Anything goes  ' },
      { cookie: admin.cookie },
    );

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    expectNoCors(response);

    const body = await readJson<CreateChannelResponse>(response);
    expect(body.name).toBe('gen-eral');
    expect(Number.isSafeInteger(body.id)).toBe(true);
    expect(Object.keys(body).sort()).toEqual(['id', 'name']);

    const row = await getChannelById(TEST_DB, body.id);
    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      id: body.id,
      name: 'gen-eral',
      topic: 'Anything goes',
      position: 1,
      createdBy: admin.account.id,
      archivedAt: null,
    });
    expect(Date.parse(row?.createdAt ?? '')).toBeGreaterThanOrEqual(before - 5_000);
    expect(row?.updatedAt).toBe(row?.createdAt);
  });

  it('stores null for an omitted or empty topic', async () => {
    const admin = await adminFixture();

    const omitted = await jsonMutation(
      '/api/channels',
      { name: 'omitted' },
      { cookie: admin.cookie },
    );
    expect(omitted.status).toBe(201);

    const empty = await jsonMutation(
      '/api/channels',
      { name: 'empty', topic: '   ' },
      { cookie: admin.cookie },
    );
    expect(empty.status).toBe(201);

    const emptyId = (await readJson<CreateChannelResponse>(empty)).id;
    expect((await getChannelById(TEST_DB, emptyId))?.topic).toBeNull();

    const rows = await channelRows();
    expect(rows.map((row) => row.topic)).toEqual([null, null]);
  });

  it('rejects a duplicate name with conflict', async () => {
    const admin = await adminFixture();

    const first = await jsonMutation(
      '/api/channels',
      { name: 'general' },
      { cookie: admin.cookie },
    );
    expect(first.status).toBe(201);

    for (const name of ['general', 'General', '  GENERAL  ']) {
      const response = await jsonMutation(
        '/api/channels',
        { name },
        { cookie: admin.cookie },
      );
      expect(response.status, name).toBe(409);
      expect(await readJson(response)).toEqual({
        error: { code: 'conflict', message: 'Conflict' },
      });
    }

    expect(await channelRows()).toHaveLength(1);
  });

  it('appends after the current maximum position', async () => {
    const admin = await adminFixture();
    const now = new Date().toISOString();

    for (const [name, position] of [
      ['first', 3],
      ['second', 8],
    ] as const) {
      await TEST_DB.prepare(
        `INSERT INTO channels (name, topic, position, created_by, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?)`,
      )
        .bind(name, position, admin.account.id, now, now)
        .run();
    }

    const response = await jsonMutation(
      '/api/channels',
      { name: 'appended' },
      { cookie: admin.cookie },
    );
    expect(response.status).toBe(201);

    const created = (await readJson<CreateChannelResponse>(response)).id;
    expect((await getChannelById(TEST_DB, created))?.position).toBe(9);
  });

  it('writes an audit row and bumps config version exactly once', async () => {
    const admin = await adminFixture();
    await setSetting(TEST_DB, SETTING_KEYS.serverConfigVersion, '5');

    const response = await jsonMutation(
      '/api/channels',
      { name: 'general' },
      {
        cookie: admin.cookie,
        headers: { 'CF-Connecting-IP': '203.0.113.44' },
      },
    );
    expect(response.status).toBe(201);

    const id = (await readJson<CreateChannelResponse>(response)).id;
    expect(await auditRows()).toEqual([
      {
        accountId: admin.account.id,
        action: 'channel.create',
        target: String(id),
        ip: '203.0.113.44',
      },
    ]);
    expect(await configVersion()).toBe(6);
  });

  it('rejects invalid names, topics, and unknown fields before writing', async () => {
    const admin = await adminFixture();

    const invalidBodies: ReadonlyArray<Record<string, unknown>> = [
      {},
      { name: '' },
      { name: '   ' },
      { name: 'has space' },
      { name: 'bad_name' },
      { name: 'bad.slash' },
      { name: 'x'.repeat(CHANNEL_NAME_MAX_LENGTH + 1) },
      { name: 42 },
      { name: 'ok', topic: 5 },
      { name: 'ok', topic: 'x'.repeat(CHANNEL_TOPIC_MAX_LENGTH + 1) },
      { name: 'ok', extra: true },
      { name: 'ok', position: 2 },
    ];

    for (const body of invalidBodies) {
      const response = await jsonMutation('/api/channels', body, {
        cookie: admin.cookie,
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await readJson(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }

    expect(await channelRows()).toEqual([]);
  });

  it('accepts a name and topic at the maximum lengths', async () => {
    const admin = await adminFixture();
    const name = 'a'.repeat(CHANNEL_NAME_MAX_LENGTH);
    const topic = 't'.repeat(CHANNEL_TOPIC_MAX_LENGTH);

    const response = await jsonMutation(
      '/api/channels',
      { name, topic },
      { cookie: admin.cookie },
    );
    expect(response.status).toBe(201);
    const id = (await readJson<CreateChannelResponse>(response)).id;

    const row = await getChannelById(TEST_DB, id);
    expect(row?.name).toBe(name);
    expect(row?.topic).toBe(topic);
  });
});

describe('channel mutation origin rules', () => {
  it('requires the exact Origin and X-Bothy header', async () => {
    const admin = await adminFixture();
    const body = { name: 'general' };

    const noOrigin = await jsonMutation('/api/channels', body, {
      cookie: admin.cookie,
      origin: null,
    });
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await jsonMutation('/api/channels', body, {
      cookie: admin.cookie,
      origin: 'https://evil.example.com',
    });
    expect(wrongOrigin.status).toBe(403);

    const noXBothy = await jsonMutation('/api/channels', body, {
      cookie: admin.cookie,
      headers: { 'X-Bothy': '' },
    });
    expect(noXBothy.status).toBe(403);

    expect(await channelRows()).toEqual([]);
  });
});
