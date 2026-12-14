// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/crypto';
import { getAccountById } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import {
  currentCode,
  seedAccount,
  TEST_DB,
  type SeededAccount,
} from '../auth/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
  TEST_ORIGIN,
} from '../helpers';
import {
  countRows,
  createSessionFor,
  emptyMutation,
  expectNoContentHeaders,
  insertPushSubscription,
  insertReset,
  insertSeal,
  jsonMutation,
} from './helpers';

interface MembersResponse {
  readonly members: ReadonlyArray<{
    id: number;
    username: string;
    role: string;
    avatarMediaId: string | null;
    status: string;
  }>;
}

interface ResetResponse {
  readonly url: string;
  readonly expiresAt: string;
}

interface AdminFixture extends SeededAccount {
  readonly cookie: string;
  readonly sid: string;
}

async function adminFixture(
  options: Parameters<typeof seedAccount>[0] = {},
): Promise<AdminFixture> {
  const seeded = await seedAccount({ role: 'admin', username: 'admin', ...options });
  const session = await createSessionFor(seeded.account);
  return { ...seeded, ...session };
}

function wrongCode(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

async function auditRows(): Promise<
  ReadonlyArray<{ accountId: number; action: string; target: string | null; ip: string | null }>
> {
  const result = await TEST_DB.prepare(
    `SELECT account_id AS accountId, action, target, ip
     FROM admin_audit ORDER BY id ASC`,
  ).all<{ accountId: number; action: string; target: string | null; ip: string | null }>();
  return result.results;
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/members', () => {
  it('requires a session', async () => {
    const response = await requestApi('/api/members');
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('lists every account, disabled ones included, admins first then username', async () => {
    const amy = await seedAccount({ username: 'amy', role: 'admin' });
    const zed = await seedAccount({ username: 'zed', role: 'admin' });
    const alice = await seedAccount({ username: 'alice' });
    const bob = await seedAccount({ username: 'bob', status: 'disabled' });
    const session = await createSessionFor(alice.account);

    const response = await requestApi('/api/members', { cookie: session.cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expectNoCors(response);

    const body = await readJson<MembersResponse>(response);
    expect(body.members.map((member) => member.username)).toEqual([
      'amy',
      'zed',
      'alice',
      'bob',
    ]);
    expect(body.members).toEqual([
      { id: amy.account.id, username: 'amy', role: 'admin', avatarMediaId: null, status: 'active' },
      { id: zed.account.id, username: 'zed', role: 'admin', avatarMediaId: null, status: 'active' },
      { id: alice.account.id, username: 'alice', role: 'member', avatarMediaId: null, status: 'active' },
      { id: bob.account.id, username: 'bob', role: 'member', avatarMediaId: null, status: 'disabled' },
    ]);
  });
});

describe('PATCH /api/members/:id', () => {
  it('requires an admin session', async () => {
    const actor = await seedAccount({ username: 'alice' });
    const target = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(actor.account);

    const response = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'admin' },
      { cookie: session.cookie, code: await currentCode(actor.secret) },
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'role_required', message: 'Admin role required' },
    });
  });

  it('returns totp_required when the step-up code is missing', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });

    const response = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'admin' },
      { cookie: admin.cookie },
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'totp_required', message: 'TOTP code required' },
    });

    const row = await getAccountById(TEST_DB, target.account.id);
    expect(row?.role).toBe('member');
    expect(await auditRows()).toHaveLength(0);
  });

  it('returns invalid_credentials for a wrong step-up code', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });
    const code = await currentCode(admin.secret);

    const response = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'admin' },
      { cookie: admin.cookie, code: wrongCode(code) },
    );

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });
    expect((await getAccountById(TEST_DB, target.account.id))?.role).toBe('member');
  });

  it('promotes a member and writes an audit row without secrets', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });
    const code = await currentCode(admin.secret);

    const response = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'admin' },
      {
        cookie: admin.cookie,
        code,
        headers: { 'CF-Connecting-IP': '203.0.113.9' },
      },
    );

    expectNoContentHeaders(response);
    expect((await getAccountById(TEST_DB, target.account.id))?.role).toBe('admin');

    expect(await auditRows()).toEqual([
      {
        accountId: admin.account.id,
        action: 'member.role',
        target: 'bob',
        ip: '203.0.113.9',
      },
    ]);

    const raw = await TEST_DB.prepare(
      `SELECT action, target, ip, created_at AS createdAt FROM admin_audit`,
    ).first<{ action: string; target: string; ip: string; createdAt: string }>();
    expect(raw?.action).toBe('member.role');
    expect(raw?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(raw)).not.toContain(code);
  });

  it('rejects a replayed step-up code', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });
    const code = await currentCode(admin.secret);

    const first = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'admin' },
      { cookie: admin.cookie, code },
    );
    expect(first.status).toBe(204);

    const replay = await jsonMutation(
      `/api/members/${target.account.id}`,
      { role: 'member' },
      { cookie: admin.cookie, code },
    );
    expect(replay.status).toBe(401);
    expect(await readJson(replay)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });
    expect((await getAccountById(TEST_DB, target.account.id))?.role).toBe('admin');
  });

  it('refuses to demote the final active admin', async () => {
    const admin = await adminFixture();

    const response = await jsonMutation(
      `/api/members/${admin.account.id}`,
      { role: 'member' },
      { cookie: admin.cookie, code: await currentCode(admin.secret) },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      error: { code: 'last_admin', message: 'Cannot remove or demote the final admin' },
    });
    expect((await getAccountById(TEST_DB, admin.account.id))?.role).toBe('admin');
  });

  it('allows demoting an admin while another active admin remains', async () => {
    const admin = await adminFixture();
    const other = await seedAccount({ username: 'other', role: 'admin' });

    const response = await jsonMutation(
      `/api/members/${other.account.id}`,
      { role: 'member' },
      { cookie: admin.cookie, code: await currentCode(admin.secret) },
    );

    expect(response.status).toBe(204);
    expect((await getAccountById(TEST_DB, other.account.id))?.role).toBe('member');
  });

  it('does not count a disabled admin when guarding the final admin', async () => {
    const admin = await adminFixture();
    await seedAccount({ username: 'old', role: 'admin', status: 'disabled' });

    const response = await jsonMutation(
      `/api/members/${admin.account.id}`,
      { role: 'member' },
      { cookie: admin.cookie, code: await currentCode(admin.secret) },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({ error: { code: 'last_admin' } });
  });

  it('returns not_found for an unknown id and bad_request for a malformed id', async () => {
    const admin = await adminFixture();
    const code = await currentCode(admin.secret);

    const unknown = await jsonMutation(
      '/api/members/999999',
      { role: 'admin' },
      { cookie: admin.cookie, code },
    );
    expect(unknown.status).toBe(404);

    const malformed = await jsonMutation(
      '/api/members/abc',
      { role: 'admin' },
      { cookie: admin.cookie },
    );
    expect(malformed.status).toBe(400);
  });

  it('rejects unknown fields and invalid roles before any database access', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });

    for (const body of [
      { role: 'admin', username: 'bob' },
      { role: 'owner' },
      {},
    ]) {
      const response = await jsonMutation(
        `/api/members/${target.account.id}`,
        body,
        { cookie: admin.cookie },
      );
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('DELETE /api/members/:id', () => {
  it('refuses to remove the final admin', async () => {
    const admin = await adminFixture();

    const response = await emptyMutation(`/api/members/${admin.account.id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({ error: { code: 'last_admin' } });
    expect((await getAccountById(TEST_DB, admin.account.id))?.status).toBe('active');
  });

  it('refuses to remove yourself when another admin exists', async () => {
    const admin = await adminFixture();
    await seedAccount({ username: 'other', role: 'admin' });

    const response = await emptyMutation(`/api/members/${admin.account.id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({
      error: { code: 'bad_request', message: 'Bad request' },
    });
    expect((await getAccountById(TEST_DB, admin.account.id))?.status).toBe('active');
  });

  it('disables the member, drops sessions and push, deletes unused resets, and forces rotation', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });
    const targetSession = await createSessionFor(target.account);

    await insertSeal(target.account.id);
    await insertPushSubscription(target.account.id);
    const unused = await insertReset(target.account.id, admin.account.id);
    const used = await insertReset(target.account.id, admin.account.id, {
      usedAt: new Date().toISOString(),
    });

    const response = await emptyMutation(`/api/members/${target.account.id}`, {
      method: 'DELETE',
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
      headers: { 'CF-Connecting-IP': '198.51.100.4' },
    });

    expectNoContentHeaders(response);

    expect((await getAccountById(TEST_DB, target.account.id))?.status).toBe('disabled');
    expect(await countRows('sessions', 'account_id = ?', [target.account.id])).toBe(0);
    expect(await countRows('push_subscriptions', 'account_id = ?', [target.account.id])).toBe(0);
    expect(await countRows('password_resets', 'id = ?', [unused.id])).toBe(0);
    expect(await countRows('password_resets', 'id = ?', [used.id])).toBe(1);

    const state = await TEST_DB.prepare(
      `SELECT value FROM settings WHERE key = 'server.rotation_state'`,
    ).first<{ value: string }>();
    expect(state?.value).toBe('pending');

    expect(await auditRows()).toEqual([
      {
        accountId: admin.account.id,
        action: 'member.remove',
        target: 'bob',
        ip: '198.51.100.4',
      },
    ]);

    // The removed account's own session can no longer read anything.
    const after = await requestApi('/api/session', { cookie: targetSession.cookie });
    expect(after.status).toBe(401);
  });

  it('returns not_found for an unknown id', async () => {
    const admin = await adminFixture();

    const response = await emptyMutation('/api/members/999999', {
      method: 'DELETE',
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(404);
  });
});

describe('POST /api/members/:id/reset', () => {
  it('requires a step-up code', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });

    const response = await emptyMutation(`/api/members/${target.account.id}/reset`, {
      cookie: admin.cookie,
    });

    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({ error: { code: 'totp_required' } });
  });

  it('refuses your own account with bad_request', async () => {
    const admin = await adminFixture();

    const response = await emptyMutation(`/api/members/${admin.account.id}/reset`, {
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({
      error: { code: 'bad_request', message: 'Bad request' },
    });
  });

  it('returns not_found for a disabled target', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob', status: 'disabled' });

    const response = await emptyMutation(`/api/members/${target.account.id}/reset`, {
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(404);
  });

  it('creates a single-use token, stores only its hash, and audits the action', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });
    const before = Date.now();

    const response = await emptyMutation(`/api/members/${target.account.id}/reset`, {
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    const body = await readJson<ResetResponse>(response);
    expect(body.url.startsWith(`${TEST_ORIGIN}/reset#`)).toBe(true);

    const token = body.url.slice(`${TEST_ORIGIN}/reset#`.length);
    expect(token.length).toBeGreaterThanOrEqual(40);
    const expiresMs = Date.parse(body.expiresAt);
    expect(expiresMs - before).toBeGreaterThan(23 * 60 * 60 * 1_000);
    expect(expiresMs - before).toBeLessThanOrEqual(24 * 60 * 60 * 1_000 + 5_000);

    const hash = await sha256Hex(token);
    const row = await TEST_DB.prepare(
      `SELECT account_id AS accountId, created_by AS createdBy, used_at AS usedAt
       FROM password_resets WHERE id = ?`,
    )
      .bind(hash)
      .first<{ accountId: number; createdBy: number; usedAt: string | null }>();
    expect(row).toEqual({
      accountId: target.account.id,
      createdBy: admin.account.id,
      usedAt: null,
    });

    const raw = await TEST_DB.prepare('SELECT id FROM password_resets').all<{ id: string }>();
    expect(raw.results.map((entry) => entry.id)).not.toContain(token);

    expect(await auditRows()).toEqual([
      {
        accountId: admin.account.id,
        action: 'member.reset',
        target: 'bob',
        ip: 'unknown',
      },
    ]);
    const auditText = JSON.stringify(await auditRows());
    expect(auditText).not.toContain(token);
  });

  it('replaces any unused reset for the account', async () => {
    const admin = await adminFixture();
    const target = await seedAccount({ username: 'bob' });

    const first = await emptyMutation(`/api/members/${target.account.id}/reset`, {
      cookie: admin.cookie,
      code: await currentCode(admin.secret),
    });
    const firstToken = (await readJson<ResetResponse>(first)).url.split('#')[1] ?? '';

    const second = await emptyMutation(`/api/members/${target.account.id}/reset`, {
      cookie: admin.cookie,
      code: await currentCode(admin.secret, Math.floor(Date.now() / 1_000) + 30),
    });
    expect(second.status).toBe(201);

    expect(await countRows('password_resets', 'account_id = ? AND used_at IS NULL', [
      target.account.id,
    ])).toBe(1);

    const oldValidate = await jsonMutation('/api/reset/validate', { token: firstToken });
    expect(oldValidate.status).toBe(403);
    expect(await readJson(oldValidate)).toMatchObject({ error: { code: 'reset_invalid' } });
  });
});
