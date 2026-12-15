// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { writeAdminAudit } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import { seedAccount, TEST_DB } from '../auth/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
} from '../helpers';
import { createSessionFor } from './helpers';

interface AuditResponse {
  readonly entries: ReadonlyArray<{
    id: number;
    actor: string;
    action: string;
    target: string | null;
    createdAt: string;
  }>;
}

async function seedAuditRows(actorId: number, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await writeAdminAudit(TEST_DB, {
      accountId: actorId,
      action: 'member.role',
      target: `target-${index}`,
      ip: '203.0.113.50',
      createdAt: new Date(Date.now() + index * 1_000).toISOString(),
    });
  }
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/audit', () => {
  it('requires an admin session', async () => {
    expect((await requestApi('/api/audit')).status).toBe(401);

    const member = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(member.account);
    const response = await requestApi('/api/audit', { cookie: session.cookie });
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({ error: { code: 'role_required' } });
  });

  it('returns newest first with only actor, action, target, and time', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const other = await seedAccount({ username: 'other', role: 'admin' });
    const session = await createSessionFor(admin.account);

    await writeAdminAudit(TEST_DB, {
      accountId: admin.account.id,
      action: 'invite.create',
      target: 'invite-1',
      ip: '203.0.113.1',
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    await writeAdminAudit(TEST_DB, {
      accountId: other.account.id,
      action: 'member.remove',
      target: 'bob',
      ip: '203.0.113.2',
      createdAt: '2026-12-11T11:00:00.000Z',
    });

    const response = await requestApi('/api/audit', { cookie: session.cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expectNoCors(response);

    const text = await response.text();
    const body = JSON.parse(text) as AuditResponse;
    expect(body.entries).toEqual([
      {
        id: 2,
        actor: 'other',
        action: 'member.remove',
        target: 'bob',
        createdAt: '2026-12-11T11:00:00.000Z',
      },
      {
        id: 1,
        actor: 'admin',
        action: 'invite.create',
        target: 'invite-1',
        createdAt: '2026-12-11T10:00:00.000Z',
      },
    ]);

    for (const entry of body.entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'action',
        'actor',
        'createdAt',
        'id',
        'target',
      ]);
    }

    expect(text).not.toContain('203.0.113.1');
    expect(text).not.toContain('203.0.113.2');
    expect(text).not.toContain('ip');
  });

  it('defaults to 100 entries and caps at 200', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await seedAuditRows(admin.account.id, 205);

    const defaultRead = await requestApi('/api/audit', { cookie: session.cookie });
    const defaultBody = await readJson<AuditResponse>(defaultRead);
    expect(defaultBody.entries).toHaveLength(100);
    expect(defaultBody.entries[0]?.target).toBe('target-204');

    const capped = await requestApi('/api/audit?limit=500', { cookie: session.cookie });
    const cappedBody = await readJson<AuditResponse>(capped);
    expect(cappedBody.entries).toHaveLength(200);
  });

  it('honours an explicit limit and rejects malformed queries', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await seedAuditRows(admin.account.id, 5);

    const limited = await requestApi('/api/audit?limit=2', { cookie: session.cookie });
    const body = await readJson<AuditResponse>(limited);
    expect(body.entries.map((entry) => entry.target)).toEqual([
      'target-4',
      'target-3',
    ]);

    for (const path of [
      '/api/audit?limit=0',
      '/api/audit?limit=-1',
      '/api/audit?limit=abc',
      '/api/audit?limit=1&limit=2',
      '/api/audit?extra=1',
    ]) {
      const response = await requestApi(path, { cookie: session.cookie });
      expect(response.status, path).toBe(400);
    }
  });

  it('searches actor, action, and target case-insensitively, newest first', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const alex = await seedAccount({ username: 'alex', role: 'admin' });
    const sam = await seedAccount({ username: 'sam', role: 'admin' });
    const session = await createSessionFor(admin.account);

    await writeAdminAudit(TEST_DB, {
      accountId: alex.account.id,
      action: 'invite.create',
      target: 'invite-1',
      ip: '203.0.113.10',
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    await writeAdminAudit(TEST_DB, {
      accountId: sam.account.id,
      action: 'member.remove',
      target: 'Alice',
      ip: '203.0.113.11',
      createdAt: '2026-12-11T11:00:00.000Z',
    });
    await writeAdminAudit(TEST_DB, {
      accountId: admin.account.id,
      action: 'channel.patch',
      target: 'general',
      ip: '203.0.113.12',
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    const byActor = await requestApi('/api/audit?q=ALEX', { cookie: session.cookie });
    expect(byActor.status).toBe(200);
    const actorBody = await readJson<AuditResponse>(byActor);
    expect(actorBody.entries.map((entry) => entry.id)).toEqual([1]);

    const byAction = await requestApi('/api/audit?q=INVITE', { cookie: session.cookie });
    const actionBody = await readJson<AuditResponse>(byAction);
    expect(actionBody.entries.map((entry) => entry.action)).toEqual([
      'invite.create',
    ]);

    const byTarget = await requestApi('/api/audit?q=alice', { cookie: session.cookie });
    const targetBody = await readJson<AuditResponse>(byTarget);
    expect(targetBody.entries.map((entry) => entry.target)).toEqual(['Alice']);

    const combined = await requestApi('/api/audit?q=a', { cookie: session.cookie });
    const combinedBody = await readJson<AuditResponse>(combined);
    expect(combinedBody.entries.map((entry) => entry.id)).toEqual([3, 2, 1]);

    for (const entry of combinedBody.entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'action',
        'actor',
        'createdAt',
        'id',
        'target',
      ]);
    }

    const text = await (await requestApi('/api/audit?q=a', { cookie: session.cookie })).text();
    expect(text).not.toContain('203.0.113');
    expect(text).not.toContain('ip');
  });

  it('treats LIKE wildcards literally and returns an empty match', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await writeAdminAudit(TEST_DB, {
      accountId: admin.account.id,
      action: 'member.role',
      target: 'bob',
      ip: '203.0.113.20',
      createdAt: '2026-12-11T10:00:00.000Z',
    });

    const wildcard = await requestApi('/api/audit?q=%25', { cookie: session.cookie });
    expect(wildcard.status).toBe(200);
    expect((await readJson<AuditResponse>(wildcard)).entries).toEqual([]);

    const underscore = await requestApi('/api/audit?q=_', { cookie: session.cookie });
    expect((await readJson<AuditResponse>(underscore)).entries).toEqual([]);

    const none = await requestApi('/api/audit?q=zzz', { cookie: session.cookie });
    expect((await readJson<AuditResponse>(none)).entries).toEqual([]);
  });

  it('rejects empty, whitespace-only, too-long, and unknown search queries', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);

    for (const path of [
      '/api/audit?q=',
      '/api/audit?q=%20%20',
      `/api/audit?q=${'a'.repeat(101)}`,
      '/api/audit?q=alex&extra=1',
      '/api/audit?q=alex&q=sam',
    ]) {
      const response = await requestApi(path, { cookie: session.cookie });
      expect(response.status, path).toBe(400);
    }
  });

  it('caps a searched result at 200 rows', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await seedAuditRows(admin.account.id, 205);

    const response = await requestApi('/api/audit?q=target&limit=500', {
      cookie: session.cookie,
    });
    const body = await readJson<AuditResponse>(response);
    expect(body.entries).toHaveLength(200);
    expect(body.entries[0]?.target).toBe('target-204');
  });
});
