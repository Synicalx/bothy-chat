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
});
