// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '../../src/crypto';
import { resetDatabase } from '../db/helpers';
import {
  createInvite,
  currentCode,
  seedAccount,
  TEST_DB,
} from '../auth/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
  requestApi,
  TEST_ORIGIN,
} from '../helpers';
import {
  createSessionFor,
  emptyMutation,
  expectNoContentHeaders,
  jsonMutation,
} from './helpers';

interface InviteListResponse {
  readonly invites: ReadonlyArray<{
    id: string;
    createdAt: string;
    expiresAt: string;
    usedBy: number | null;
    revokedAt: string | null;
  }>;
}

interface CreateInviteResponse {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: string;
}

async function adminSession(username = 'admin'): Promise<{
  seeded: Awaited<ReturnType<typeof seedAccount>>;
  cookie: string;
}> {
  const seeded = await seedAccount({ username, role: 'admin' });
  const session = await createSessionFor(seeded.account);
  return { seeded, cookie: session.cookie };
}

async function auditActions(): Promise<string[]> {
  const result = await TEST_DB.prepare(
    'SELECT action, target FROM admin_audit ORDER BY id ASC',
  ).all<{ action: string; target: string | null }>();
  return result.results.map((row) => row.action);
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/invites', () => {
  it('requires an admin session', async () => {
    expect((await requestApi('/api/invites')).status).toBe(401);

    const member = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(member.account);
    const response = await requestApi('/api/invites', { cookie: session.cookie });
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({ error: { code: 'role_required' } });
  });

  it('lists used and revoked invites without ever returning the code', async () => {
    const { seeded, cookie } = await adminSession();
    const active = await createInvite({ createdBy: seeded.account.id });
    const used = await createInvite({
      createdBy: seeded.account.id,
      usedBy: seeded.account.id,
      usedAt: new Date().toISOString(),
    });
    const revoked = await createInvite({
      createdBy: seeded.account.id,
      revokedAt: new Date().toISOString(),
    });

    const response = await requestApi('/api/invites', { cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expectNoCors(response);

    const text = await response.text();
    const body = JSON.parse(text) as InviteListResponse;
    expect(body.invites.map((invite) => invite.id).sort()).toEqual(
      [active.id, used.id, revoked.id].sort(),
    );

    for (const invite of body.invites) {
      expect(Object.keys(invite).sort()).toEqual([
        'createdAt',
        'expiresAt',
        'id',
        'revokedAt',
        'usedBy',
      ]);
    }

    for (const invite of [active, used, revoked]) {
      expect(text).not.toContain(invite.code);
      expect(text).not.toContain(await sha256Hex(invite.code));
    }
  });
});

describe('POST /api/invites', () => {
  it('requires a step-up code and an admin session', async () => {
    const { cookie } = await adminSession();

    const missing = await jsonMutation('/api/invites', {}, { cookie });
    expect(missing.status).toBe(403);
    expect(await readJson(missing)).toMatchObject({ error: { code: 'totp_required' } });

    const member = await seedAccount({ username: 'alice' });
    const memberSession = await createSessionFor(member.account);
    const notAdmin = await jsonMutation('/api/invites', {}, { cookie: memberSession.cookie });
    expect(notAdmin.status).toBe(403);
    expect(await readJson(notAdmin)).toMatchObject({ error: { code: 'role_required' } });
  });

  it('creates a 24 hour invite by default and stores only the hash', async () => {
    const { seeded, cookie } = await adminSession();
    const before = Date.now();

    const response = await jsonMutation(
      '/api/invites',
      {},
      { cookie, code: await currentCode(seeded.secret) },
    );

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    const body = await readJson<CreateInviteResponse>(response);
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(body.code.length).toBeGreaterThanOrEqual(40);

    const expiresMs = Date.parse(body.expiresAt);
    expect(expiresMs - before).toBeGreaterThan(23.9 * 60 * 60 * 1_000);
    expect(expiresMs - before).toBeLessThanOrEqual(24 * 60 * 60 * 1_000 + 5_000);

    const row = await TEST_DB.prepare(
      'SELECT code_hash AS codeHash, created_by AS createdBy FROM invites WHERE id = ?',
    )
      .bind(body.id)
      .first<{ codeHash: string; createdBy: number }>();
    expect(row).toEqual({
      codeHash: await sha256Hex(body.code),
      createdBy: seeded.account.id,
    });

    const raw = await TEST_DB.prepare('SELECT code_hash AS codeHash FROM invites').all<{
      codeHash: string;
    }>();
    expect(raw.results.map((entry) => entry.codeHash)).not.toContain(body.code);

    expect(await auditActions()).toEqual(['invite.create']);

    const audit = await TEST_DB.prepare(
      'SELECT action, target, ip FROM admin_audit ORDER BY id DESC LIMIT 1',
    ).first<{ action: string; target: string | null; ip: string | null }>();
    expect(audit?.action).toBe('invite.create');
    expect(audit?.target).toBe(body.id);
    expect(JSON.stringify(audit)).not.toContain(body.code);
  });

  it('accepts 1 and 24 hours and rejects values outside the range', async () => {
    const { seeded, cookie } = await adminSession();

    const oneHour = await jsonMutation(
      '/api/invites',
      { expiresInHours: 1 },
      { cookie, code: await currentCode(seeded.secret) },
    );
    expect(oneHour.status).toBe(201);
    const oneHourBody = await readJson<CreateInviteResponse>(oneHour);
    expect(Date.parse(oneHourBody.expiresAt) - Date.now()).toBeGreaterThan(
      59 * 60 * 1_000,
    );
    expect(Date.parse(oneHourBody.expiresAt) - Date.now()).toBeLessThanOrEqual(
      60 * 60 * 1_000 + 5_000,
    );

    const oneDay = await jsonMutation(
      '/api/invites',
      { expiresInHours: 24 },
      {
        cookie,
        code: await currentCode(seeded.secret, Math.floor(Date.now() / 1_000) + 30),
      },
    );
    expect(oneDay.status).toBe(201);
    const oneDayBody = await readJson<CreateInviteResponse>(oneDay);
    expect(Date.parse(oneDayBody.expiresAt) - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1_000,
    );
    expect(Date.parse(oneDayBody.expiresAt) - Date.now()).toBeLessThanOrEqual(
      24 * 60 * 60 * 1_000 + 5_000,
    );

    for (const expiresInHours of [0, 25, 1.5, '7']) {
      const response = await jsonMutation('/api/invites', { expiresInHours }, { cookie });
      expect(response.status, String(expiresInHours)).toBe(400);
    }

    const unknown = await jsonMutation(
      '/api/invites',
      { expiresInHours: 7, code: 'leak' },
      { cookie },
    );
    expect(unknown.status).toBe(400);

    const oldField = await jsonMutation('/api/invites', { expiresInDays: 7 }, { cookie });
    expect(oldField.status).toBe(400);
  });
});

describe('POST /api/invites/validate', () => {
  it('accepts an unused, unrevoked, unexpired invite', async () => {
    const { seeded } = await adminSession();
    const invite = await createInvite({ createdBy: seeded.account.id });

    const response = await jsonMutation('/api/invites/validate', { code: invite.code });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expect(await readJson(response)).toEqual({
      valid: true,
      expiresAt: expect.any(String),
    });
  });

  it('returns a generic invite_invalid for used, revoked, expired, and unknown codes', async () => {
    const { seeded } = await adminSession();
    const now = Date.now();

    const codes = [
      (
        await createInvite({
          createdBy: seeded.account.id,
          usedBy: seeded.account.id,
          usedAt: new Date().toISOString(),
        })
      ).code,
      (await createInvite({ createdBy: seeded.account.id, revokedAt: new Date().toISOString() })).code,
      (
        await createInvite({
          createdBy: seeded.account.id,
          expiresAt: new Date(now - 1_000).toISOString(),
        })
      ).code,
      'unknown-code',
    ];

    for (const code of codes) {
      const response = await jsonMutation('/api/invites/validate', { code });
      expect(response.status, code).toBe(403);
      expect(await readJson(response)).toEqual({
        error: { code: 'invite_invalid', message: 'Invite is invalid' },
      });
    }
  });

  it('never reveals the issuer', async () => {
    const { seeded } = await adminSession('issuer-name');
    const invite = await createInvite({ createdBy: seeded.account.id });

    const response = await jsonMutation('/api/invites/validate', { code: invite.code });
    const text = await response.text();
    expect(text).not.toContain('issuer-name');
    expect(text).not.toContain('createdBy');
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(['expiresAt', 'valid']);
  });
});

describe('DELETE /api/invites/:id', () => {
  it('revokes an unused invite and audits the action', async () => {
    const { seeded, cookie } = await adminSession();
    const invite = await createInvite({ createdBy: seeded.account.id });

    const response = await emptyMutation(`/api/invites/${invite.id}`, {
      method: 'DELETE',
      cookie,
      headers: { 'CF-Connecting-IP': '192.0.2.7' },
    });

    expectNoContentHeaders(response);

    const row = await TEST_DB.prepare(
      'SELECT revoked_at AS revokedAt FROM invites WHERE id = ?',
    )
      .bind(invite.id)
      .first<{ revokedAt: string | null }>();
    expect(row?.revokedAt).toBeTruthy();

    const audit = await TEST_DB.prepare(
      'SELECT action, target, ip FROM admin_audit ORDER BY id DESC LIMIT 1',
    ).first<{ action: string; target: string | null; ip: string | null }>();
    expect(audit).toEqual({
      action: 'invite.revoke',
      target: invite.id,
      ip: '192.0.2.7',
    });
  });

  it('refuses to revoke a used or already revoked invite', async () => {
    const { seeded, cookie } = await adminSession();
    const used = await createInvite({
      createdBy: seeded.account.id,
      usedBy: seeded.account.id,
      usedAt: new Date().toISOString(),
    });
    const revoked = await createInvite({
      createdBy: seeded.account.id,
      revokedAt: new Date().toISOString(),
    });

    for (const invite of [used, revoked]) {
      const response = await emptyMutation(`/api/invites/${invite.id}`, {
        method: 'DELETE',
        cookie,
      });
      expect(response.status, invite.id).toBe(409);
      expect(await readJson(response)).toMatchObject({ error: { code: 'conflict' } });
    }
  });

  it('returns not_found for an unknown UUID and bad_request for a malformed id', async () => {
    const { cookie } = await adminSession();

    const unknown = await emptyMutation(
      '/api/invites/00000000-0000-4000-8000-000000000000',
      { method: 'DELETE', cookie },
    );
    expect(unknown.status).toBe(404);

    const malformed = await emptyMutation('/api/invites/not-a-uuid', {
      method: 'DELETE',
      cookie,
    });
    expect(malformed.status).toBe(400);
  });

  it('requires an admin session', async () => {
    const { seeded } = await adminSession();
    const invite = await createInvite({ createdBy: seeded.account.id });
    const member = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(member.account);

    const response = await emptyMutation(`/api/invites/${invite.id}`, {
      method: 'DELETE',
      cookie: session.cookie,
    });
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({ error: { code: 'role_required' } });
  });
});

describe('invite origin rules', () => {
  it('still requires an exact Origin and X-Bothy on public validate', async () => {
    const { seeded } = await adminSession();
    const invite = await createInvite({ createdBy: seeded.account.id });

    const noOrigin = await jsonMutation(
      '/api/invites/validate',
      { code: invite.code },
      { origin: null },
    );
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await jsonMutation(
      '/api/invites/validate',
      { code: invite.code },
      { origin: 'https://evil.example.com' },
    );
    expect(wrongOrigin.status).toBe(403);

    const noXBothy = await jsonMutation(
      '/api/invites/validate',
      { code: invite.code },
      { headers: { 'X-Bothy': '' } },
    );
    expect(noXBothy.status).toBe(403);

    const accepted = await jsonMutation(
      '/api/invites/validate',
      { code: invite.code },
      { origin: TEST_ORIGIN },
    );
    expect(accepted.status).toBe(200);
  });
});
