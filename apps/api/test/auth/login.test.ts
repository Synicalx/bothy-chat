// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { base64ToBytes, sha256Hex } from '../../src/crypto';
import { resetDatabase } from '../db/helpers';
import {
  currentCode,
  extractSid,
  seedAccount,
  TEST_DB,
  type SeededAccount,
} from './helpers';
import {
  expectBaseHeaders,
  readJson,
  requestApi,
  requestJson,
  TEST_ORIGIN,
} from '../helpers';

interface LoginPasswordResponse {
  readonly pendingToken: string;
  readonly totpRequired: boolean;
}

interface SessionResponse {
  readonly account: {
    id: number;
    username: string;
    role: string;
    avatarMediaId: string | null;
  };
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

function loginPassword(username: string, authKey: string): Promise<Response> {
  return requestJson('/api/login/password', { username, authKey });
}

function loginTotp(pendingToken: string, code: string): Promise<Response> {
  return requestJson('/api/login/totp', { pendingToken, code });
}

async function login(seeded: SeededAccount): Promise<Response> {
  const password = await loginPassword(seeded.account.username, seeded.authKey);
  const { pendingToken } = await readJson<LoginPasswordResponse>(password);
  return loginTotp(pendingToken, await currentCode(seeded.secret));
}

async function sessionWithCookie(cookie: string): Promise<Response> {
  return requestApi('/api/session', { cookie });
}

describe('GET /api/accounts/salt', () => {
  it('returns the real salt for a known account', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const row = await TEST_DB.prepare('SELECT salt FROM accounts WHERE id = ?')
      .bind(seeded.account.id)
      .first<{ salt: string }>();

    const response = await requestApi('/api/accounts/salt?username=alice');
    expect(response.status).toBe(200);
    expect(await readJson(response)).toEqual({ salt: row?.salt });
  });

  it('does not reveal a disabled account through the salt endpoint', async () => {
    const disabled = await seedAccount({ username: 'disabled', status: 'disabled' });
    const response = await requestApi('/api/accounts/salt?username=disabled');
    const body = await readJson<{ salt: string }>(response);

    expect(body.salt).not.toBe(disabled.account.salt);
    expect(base64ToBytes(body.salt)?.length).toBe(16);
  });

  it('returns a deterministic 16 byte fake salt for unknown usernames', async () => {
    const first = await requestApi('/api/accounts/salt?username=ghost');
    const second = await requestApi('/api/accounts/salt?username=GHOST');
    const other = await requestApi('/api/accounts/salt?username=other');

    const firstBody = await readJson<{ salt: string }>(first);
    const secondBody = await readJson<{ salt: string }>(second);
    const otherBody = await readJson<{ salt: string }>(other);

    expect(first.status).toBe(200);
    expect(firstBody.salt).toBe(secondBody.salt);
    expect(firstBody.salt).not.toBe(otherBody.salt);
    expect(base64ToBytes(firstBody.salt)?.length).toBe(16);
  });

  it('rejects unknown query parameters', async () => {
    const response = await requestApi('/api/accounts/salt?username=alice&extra=1');
    expect(response.status).toBe(400);
  });
});

describe('POST /api/login/password', () => {
  it('returns a pending token and stores only its hash', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const response = await loginPassword('alice', seeded.authKey);

    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    const body = await readJson<LoginPasswordResponse>(response);
    expect(body.totpRequired).toBe(true);
    expect(body.pendingToken.length).toBeGreaterThan(0);

    const hash = await sha256Hex(body.pendingToken);
    const pending = await TEST_DB.prepare(
      'SELECT account_id AS accountId, totp_attempts AS attempts, used_at AS usedAt FROM login_pending WHERE id = ?',
    )
      .bind(hash)
      .first<{ accountId: number; attempts: number; usedAt: string | null }>();
    expect(pending?.accountId).toBe(seeded.account.id);
    expect(pending?.attempts).toBe(0);
    expect(pending?.usedAt).toBeNull();

    const raw = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM login_pending WHERE id = ?')
      .bind(body.pendingToken)
      .first<{ count: number }>();
    expect(raw?.count).toBe(0);
  });

  it('returns the same generic error for a bad password and an unknown user', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const first = seeded.authKey.charAt(0);
    const badAuthKey = `${first === 'A' ? 'B' : 'A'}${seeded.authKey.slice(1)}`;
    const badPassword = await loginPassword('alice', badAuthKey);
    const unknownUser = await loginPassword('ghost', seeded.authKey);

    for (const response of [badPassword, unknownUser]) {
      expect(response.status).toBe(401);
      expect(await readJson(response)).toEqual({
        error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
      });
    }
  });

  it('refuses disabled accounts and accounts without TOTP enabled', async () => {
    const disabled = await seedAccount({ username: 'disabled', status: 'disabled' });
    const noTotp = await seedAccount({ username: 'nototp', totpEnabled: 0 });

    expect((await loginPassword('disabled', disabled.authKey)).status).toBe(401);
    expect((await loginPassword('nototp', noTotp.authKey)).status).toBe(401);
  });
});

describe('POST /api/login/totp', () => {
  it('sets the session cookie and stores only the session hash', async () => {
    const seeded = await seedAccount({ username: 'alice', role: 'admin' });
    const response = await login(seeded);

    expect(response.status).toBe(200);
    const body = await readJson<SessionResponse>(response);
    expect(body.account).toEqual({
      id: seeded.account.id,
      username: 'alice',
      role: 'admin',
    });

    const setCookie = response.headers.get('Set-Cookie');
    expect(setCookie).toContain('sid=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=2592000');

    const sid = extractSid(response);
    const sessionHash = await sha256Hex(sid);
    const session = await TEST_DB.prepare('SELECT account_id AS accountId FROM sessions WHERE id = ?')
      .bind(sessionHash)
      .first<{ accountId: number }>();
    expect(session?.accountId).toBe(seeded.account.id);

    const raw = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM sessions WHERE id = ?')
      .bind(sid)
      .first<{ count: number }>();
    expect(raw?.count).toBe(0);

    const sessionResponse = await sessionWithCookie(`sid=${sid}`);
    expect(sessionResponse.status).toBe(200);
    expect(await readJson(sessionResponse)).toEqual({
      account: { ...body.account, avatarMediaId: null },
    });
  });

  it('rejects a replayed TOTP step and never creates a second session', async () => {
    const seeded = await seedAccount({ username: 'alice' });

    const firstPassword = await loginPassword('alice', seeded.authKey);
    const secondPassword = await loginPassword('alice', seeded.authKey);
    const firstToken = (await readJson<LoginPasswordResponse>(firstPassword)).pendingToken;
    const secondToken = (await readJson<LoginPasswordResponse>(secondPassword)).pendingToken;
    const code = await currentCode(seeded.secret);

    const first = await loginTotp(firstToken, code);
    expect(first.status).toBe(200);

    const replay = await loginTotp(secondToken, code);
    expect(replay.status).toBe(401);
    expect(await readJson(replay)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });

    const sessions = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM sessions').first<{
      count: number;
    }>();
    expect(sessions?.count).toBe(1);
  });

  it('rejects an expired pending token', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const token = 'expired-pending-token';
    const now = new Date();

    await TEST_DB.prepare(
      `INSERT INTO login_pending (id, account_id, created_at, expires_at, totp_attempts, used_at)
       VALUES (?, ?, ?, ?, 0, NULL)`,
    )
      .bind(
        await sha256Hex(token),
        seeded.account.id,
        new Date(now.getTime() - 600_000).toISOString(),
        new Date(now.getTime() - 1_000).toISOString(),
      )
      .run();

    const response = await loginTotp(token, await currentCode(seeded.secret));
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'pending_expired', message: 'Login expired' },
    });
  });

  it('invalidates the pending token after five failed attempts', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const password = await loginPassword('alice', seeded.authKey);
    const { pendingToken } = await readJson<LoginPasswordResponse>(password);

    const current = await currentCode(seeded.secret);
    const wrongCode = current === '000000' ? '000001' : '000000';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await loginTotp(pendingToken, wrongCode);
      expect(response.status, `attempt ${attempt}`).toBe(401);
    }

    const exhausted = await loginTotp(pendingToken, await currentCode(seeded.secret));
    expect(exhausted.status).toBe(401);
    expect(await readJson(exhausted)).toEqual({
      error: { code: 'pending_expired', message: 'Login expired' },
    });
  });
});

describe('session lifecycle', () => {
  it('returns unauthorized without a session', async () => {
    const response = await requestApi('/api/session');
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('logs out, clears the cookie, and deletes the session', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const loginResponse = await login(seeded);
    const sid = extractSid(loginResponse);

    const logout = await requestApi('/api/logout', {
      method: 'POST',
      origin: TEST_ORIGIN,
      headers: { 'X-Bothy': '1' },
      cookie: `sid=${sid}`,
    });

    expect(logout.status).toBe(204);
    expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');

    const after = await sessionWithCookie(`sid=${sid}`);
    expect(after.status).toBe(401);

    const sessions = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM sessions').first<{
      count: number;
    }>();
    expect(sessions?.count).toBe(0);
  });

  it('rejects an expired session', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const loginResponse = await login(seeded);
    const sid = extractSid(loginResponse);
    const sessionHash = await sha256Hex(sid);

    await TEST_DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
      .bind(new Date(Date.now() - 1_000).toISOString(), sessionHash)
      .run();

    const response = await sessionWithCookie(`sid=${sid}`);
    expect(response.status).toBe(401);

    const row = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM sessions WHERE id = ?')
      .bind(sessionHash)
      .first<{ count: number }>();
    expect(row?.count).toBe(0);
  });

  it('rejects a session whose account was disabled', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const loginResponse = await login(seeded);
    const sid = extractSid(loginResponse);

    await TEST_DB.prepare('UPDATE accounts SET status = ? WHERE id = ?')
      .bind('disabled', seeded.account.id)
      .run();

    const response = await sessionWithCookie(`sid=${sid}`);
    expect(response.status).toBe(401);
  });

  it('touches last_seen_at at most once per hour', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const loginResponse = await login(seeded);
    const sid = extractSid(loginResponse);
    const sessionHash = await sha256Hex(sid);

    const old = new Date(Date.now() - 2 * 60 * 60 * 1_000).toISOString();
    await TEST_DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
      .bind(old, sessionHash)
      .run();

    await sessionWithCookie(`sid=${sid}`);
    const touched = await TEST_DB.prepare(
      'SELECT last_seen_at AS lastSeenAt FROM sessions WHERE id = ?',
    )
      .bind(sessionHash)
      .first<{ lastSeenAt: string }>();
    expect(touched?.lastSeenAt).not.toBe(old);

    const recent = touched?.lastSeenAt ?? '';
    await sessionWithCookie(`sid=${sid}`);
    const again = await TEST_DB.prepare(
      'SELECT last_seen_at AS lastSeenAt FROM sessions WHERE id = ?',
    )
      .bind(sessionHash)
      .first<{ lastSeenAt: string }>();
    expect(again?.lastSeenAt).toBe(recent);
  });
});
