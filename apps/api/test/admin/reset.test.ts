// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  base64ToBytes,
  decryptTotpSecret,
  sha256Hex,
} from '../../src/crypto';
import { getAccountById, setServerKeyVersion } from '../../src/db';
import { createTestChannel, resetDatabase } from '../db/helpers';
import {
  currentCode,
  makeAccountPayload,
  seedAccount,
  TEST_DB,
  TEST_TOTP_SECRET,
} from '../auth/helpers';
import {
  expectBaseHeaders,
  readJson,
  requestApi,
  TEST_TOTP_ENC_KEY,
} from '../helpers';
import {
  countRows,
  createSessionFor,
  expectNoContentHeaders,
  insertMessage,
  insertPushSubscription,
  insertReset,
  insertSeal,
  jsonMutation,
  type ResetFixture,
} from './helpers';

interface ResetValidateResponse {
  readonly valid: boolean;
  readonly username: string;
  readonly expiresAt: string;
}

function wrongCode(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

async function resetPayload(
  token: string,
  totpCode?: string,
): Promise<Record<string, string>> {
  const payload = await makeAccountPayload('bob');
  return {
    token,
    salt: payload.salt,
    authKey: payload.authKey,
    publicKey: payload.publicKey,
    encPrivateKey: payload.encPrivateKey,
    totpSecret: payload.totpSecret,
    totpCode: totpCode ?? payload.totpCode,
  };
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('POST /api/reset/validate', () => {
  it('returns the username and expiry for a valid token without a session', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const target = await seedAccount({ username: 'bob' });
    const reset = await insertReset(target.account.id, admin.account.id);

    const response = await jsonMutation('/api/reset/validate', { token: reset.token });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expect(await readJson<ResetValidateResponse>(response)).toEqual({
      valid: true,
      username: 'bob',
      expiresAt: expect.any(String),
    });
  });

  it('returns reset_invalid for unknown, used, expired, and disabled-account tokens', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const active = await seedAccount({ username: 'active' });
    const disabled = await seedAccount({ username: 'disabled', status: 'disabled' });
    const now = Date.now();

    const tokens = [
      'unknown-token',
      (await insertReset(active.account.id, admin.account.id, {
        usedAt: new Date().toISOString(),
      })).token,
      (await insertReset(active.account.id, admin.account.id, {
        expiresAt: new Date(now - 1_000).toISOString(),
      })).token,
      (await insertReset(disabled.account.id, admin.account.id)).token,
    ];

    for (const token of tokens) {
      const response = await jsonMutation('/api/reset/validate', { token });
      expect(response.status, token).toBe(403);
      expect(await readJson(response)).toEqual({
        error: { code: 'reset_invalid', message: 'Reset is invalid' },
      });
    }
  });
});

describe('POST /api/reset', () => {
  async function fixture(): Promise<{
    admin: Awaited<ReturnType<typeof seedAccount>>;
    target: Awaited<ReturnType<typeof seedAccount>>;
    reset: ResetFixture;
    adminCookie: string;
  }> {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const target = await seedAccount({ username: 'bob' });
    const adminSession = await createSessionFor(admin.account);
    const reset = await insertReset(target.account.id, admin.account.id);
    return { admin, target, reset, adminCookie: adminSession.cookie };
  }

  it('replaces the account bundle and TOTP, drops seals, push, and sessions', async () => {
    const { admin, target, reset, adminCookie } = await fixture();
    await createSessionFor(target.account);
    await createSessionFor(target.account);

    await setServerKeyVersion(TEST_DB, 3);
    await insertSeal(target.account.id, 1);
    await insertSeal(target.account.id, 2);
    await insertSeal(target.account.id, 3);
    await insertSeal(admin.account.id, 1);
    await insertPushSubscription(target.account.id);

    const channel = await createTestChannel(target.account.id);
    await insertMessage(channel.id, target.account.id, 1);
    const messagesBefore = await countRows('messages');

    const body = await resetPayload(reset.token);
    const response = await jsonMutation('/api/reset', body);
    expectNoContentHeaders(response);

    const account = await getAccountById(TEST_DB, target.account.id);
    expect(account?.salt).toBe(body.salt);
    expect(account?.publicKey).toBe(body.publicKey);
    expect(account?.encPrivateKey).toBe(body.encPrivateKey);
    expect(account?.authKeyHash).toBe(
      await sha256Hex(base64ToBytes(body.authKey ?? '') ?? new Uint8Array()),
    );
    expect(account?.totpEnabled).toBe(1);
    expect(account?.totpLastStep).not.toBeNull();
    expect(account?.passwordChangedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(
      await decryptTotpSecret(TEST_TOTP_ENC_KEY, account?.totpSecretEnc ?? ''),
    ).toBe(TEST_TOTP_SECRET);

    expect(await countRows('server_keys', 'account_id = ?', [target.account.id])).toBe(0);
    expect(await countRows('server_keys', 'account_id = ?', [admin.account.id])).toBe(1);
    expect(await countRows('push_subscriptions', 'account_id = ?', [target.account.id])).toBe(0);
    expect(await countRows('sessions', 'account_id = ?', [target.account.id])).toBe(0);
    expect(await countRows('sessions', 'account_id = ?', [admin.account.id])).toBe(1);
    expect(await countRows('messages')).toBe(messagesBefore);

    const keyVersion = await TEST_DB.prepare(
      `SELECT value FROM settings WHERE key = 'server.key_version'`,
    ).first<{ value: string }>();
    expect(keyVersion?.value).toBe('3');

    const used = await TEST_DB.prepare(
      'SELECT used_at AS usedAt FROM password_resets WHERE id = ?',
    )
      .bind(reset.id)
      .first<{ usedAt: string | null }>();
    expect(used?.usedAt).toBeTruthy();

    // The admin session is unaffected.
    const sessionResponse = await requestApi('/api/session', { cookie: adminCookie });
    expect(sessionResponse.status).toBe(200);
  });

  it('cannot be used twice', async () => {
    const { reset } = await fixture();
    const body = await resetPayload(reset.token);

    const first = await jsonMutation('/api/reset', body);
    expect(first.status).toBe(204);

    const second = await jsonMutation('/api/reset', body);
    expect(second.status).toBe(403);
    expect(await readJson(second)).toMatchObject({ error: { code: 'reset_invalid' } });
  });

  it('does not consume the token when the TOTP code is wrong', async () => {
    const { target, reset } = await fixture();
    const before = await getAccountById(TEST_DB, target.account.id);
    const body = await resetPayload(reset.token, wrongCode(await currentCode()));

    const response = await jsonMutation('/api/reset', body);
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });

    const after = await getAccountById(TEST_DB, target.account.id);
    expect(after?.salt).toBe(before?.salt);
    expect(after?.authKeyHash).toBe(before?.authKeyHash);

    const row = await TEST_DB.prepare(
      'SELECT used_at AS usedAt FROM password_resets WHERE id = ?',
    )
      .bind(reset.id)
      .first<{ usedAt: string | null }>();
    expect(row?.usedAt).toBeNull();
  });

  it('returns reset_invalid for expired, used, unknown, and disabled-account tokens', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const target = await seedAccount({ username: 'bob' });
    const disabled = await seedAccount({ username: 'disabled', status: 'disabled' });
    const now = Date.now();

    const expired = await insertReset(target.account.id, admin.account.id, {
      expiresAt: new Date(now - 1_000).toISOString(),
    });
    const used = await insertReset(target.account.id, admin.account.id, {
      usedAt: new Date().toISOString(),
    });
    const disabledReset = await insertReset(disabled.account.id, admin.account.id);

    for (const token of [expired.token, used.token, disabledReset.token, 'unknown-token']) {
      const body = await resetPayload(token);
      const response = await jsonMutation('/api/reset', body);
      expect(response.status, token).toBe(403);
      expect(await readJson(response)).toMatchObject({ error: { code: 'reset_invalid' } });
    }

    expect((await getAccountById(TEST_DB, target.account.id))?.salt).toBe(
      target.account.salt,
    );
  });

  it('rejects unknown fields and malformed key material before touching the database', async () => {
    const { reset } = await fixture();
    const body = await resetPayload(reset.token);

    for (const invalid of [
      { ...body, username: 'bob' },
      { ...body, publicKey: 'not-base64' },
      { ...body, encPrivateKey: 'not-base64' },
      { ...body, totpCode: '12345' },
    ]) {
      const response = await jsonMutation('/api/reset', invalid);
      expect(response.status).toBe(400);
    }

    const row = await TEST_DB.prepare(
      'SELECT used_at AS usedAt FROM password_resets WHERE id = ?',
    )
      .bind(reset.id)
      .first<{ usedAt: string | null }>();
    expect(row?.usedAt).toBeNull();
  });
});
