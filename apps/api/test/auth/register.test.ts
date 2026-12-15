// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { decryptTotpSecret } from '../../src/crypto';
import { getConfigVersion } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import {
  createInvite,
  currentCode,
  makeAccountPayload,
  seedAccount,
  TEST_DB,
  TEST_TOTP_SECRET,
} from './helpers';
import { expectBaseHeaders, readJson, requestJson, TEST_TOTP_ENC_KEY } from '../helpers';

interface RegisterResponse {
  readonly id: number;
  readonly username: string;
  readonly role: string;
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('POST /api/register', () => {
  it('creates a member from a valid invite and consumes it', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const invite = await createInvite({ createdBy: admin.account.id });
    const payload = await makeAccountPayload('sam');

    const response = await requestJson('/api/register', {
      inviteCode: invite.code,
      ...payload,
    });

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    const body = await readJson<RegisterResponse>(response);
    expect(body).toEqual({ id: 2, username: 'sam', role: 'member' });

    const account = await TEST_DB.prepare(
      `SELECT role, totp_secret_enc AS totpSecretEnc FROM accounts WHERE id = ?`,
    )
      .bind(body.id)
      .first<{ role: string; totpSecretEnc: string }>();
    expect(account?.role).toBe('member');
    expect(
      await decryptTotpSecret(TEST_TOTP_ENC_KEY, account?.totpSecretEnc ?? ''),
    ).toBe(TEST_TOTP_SECRET);

    const used = await TEST_DB.prepare(
      'SELECT used_by AS usedBy, used_at AS usedAt FROM invites WHERE id = ?',
    )
      .bind(invite.id)
      .first<{ usedBy: number | null; usedAt: string | null }>();
    expect(used?.usedBy).toBe(body.id);
    expect(used?.usedAt).toBeTruthy();
    expect(await getConfigVersion(TEST_DB)).toBe(1);
  });

  it('refuses reused, revoked, expired, and unknown invites', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const now = Date.now();

    const invites = await Promise.all([
      createInvite({ createdBy: admin.account.id, usedBy: admin.account.id, usedAt: new Date().toISOString() }),
      createInvite({ createdBy: admin.account.id, revokedAt: new Date().toISOString() }),
      createInvite({ createdBy: admin.account.id, expiresAt: new Date(now - 1_000).toISOString() }),
    ]);

    const codes = [...invites.map((invite) => invite.code), 'unknown-code'];

    for (const code of codes) {
      const payload = await makeAccountPayload(`sam${Math.floor(Math.random() * 1_000_000)}`);
      const response = await requestJson('/api/register', { inviteCode: code, ...payload });

      expect(response.status, code).toBe(403);
      expect(await readJson(response)).toEqual({
        error: { code: 'invite_invalid', message: 'Invite is invalid' },
      });
    }

    const count = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM accounts').first<{
      count: number;
    }>();
    expect(count?.count).toBe(1);
  });

  it('lets exactly one of two concurrent registrations claim the invite', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const invite = await createInvite({ createdBy: admin.account.id });

    const [firstPayload, secondPayload] = await Promise.all([
      makeAccountPayload('sam'),
      makeAccountPayload('taylor'),
    ]);

    const responses = await Promise.all([
      requestJson('/api/register', { inviteCode: invite.code, ...firstPayload }),
      requestJson('/api/register', { inviteCode: invite.code, ...secondPayload }),
    ]);

    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 403]);

    const winner = responses.find((response) => response.status === 201);
    if (winner === undefined) {
      throw new Error('Expected one successful registration');
    }
    const winnerBody = await readJson<RegisterResponse>(winner);

    const accounts = await TEST_DB.prepare(
      'SELECT id, username FROM accounts WHERE username IN (?, ?) ORDER BY id',
    )
      .bind('sam', 'taylor')
      .all<{ id: number; username: string }>();
    expect(accounts.results).toHaveLength(1);
    expect(accounts.results[0]?.username).toBe(winnerBody.username);

    const used = await TEST_DB.prepare(
      'SELECT used_by AS usedBy FROM invites WHERE id = ?',
    )
      .bind(invite.id)
      .first<{ usedBy: number | null }>();
    expect(used?.usedBy).toBe(winnerBody.id);
  });

  it('returns conflict for a duplicate username and leaves the invite unused', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const invite = await createInvite({ createdBy: admin.account.id });
    const payload = await makeAccountPayload('admin');

    const response = await requestJson('/api/register', {
      inviteCode: invite.code,
      ...payload,
    });

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      error: { code: 'conflict', message: 'Username already exists' },
    });

    const used = await TEST_DB.prepare(
      'SELECT used_at AS usedAt FROM invites WHERE id = ?',
    )
      .bind(invite.id)
      .first<{ usedAt: string | null }>();
    expect(used?.usedAt).toBeNull();
  });

  it('does not consume the invite when the TOTP code is wrong', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const invite = await createInvite({ createdBy: admin.account.id });
    const current = await currentCode();
    const wrongCode = current === '999999' ? '999998' : '999999';
    const payload = { ...(await makeAccountPayload('sam')), totpCode: wrongCode };

    const response = await requestJson('/api/register', {
      inviteCode: invite.code,
      ...payload,
    });

    expect(response.status).toBe(401);

    const used = await TEST_DB.prepare(
      'SELECT used_at AS usedAt FROM invites WHERE id = ?',
    )
      .bind(invite.id)
      .first<{ usedAt: string | null }>();
    expect(used?.usedAt).toBeNull();
  });

  it('rejects unknown fields', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const invite = await createInvite({ createdBy: admin.account.id });
    const payload = await makeAccountPayload('sam');

    const response = await requestJson('/api/register', {
      inviteCode: invite.code,
      ...payload,
      role: 'admin',
    });

    expect(response.status).toBe(400);
  });
});
