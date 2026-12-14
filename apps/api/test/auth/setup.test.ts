// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { base64ToBytes, decryptTotpSecret, sha256Hex } from '../../src/crypto';
import { resetDatabase } from '../db/helpers';
import {
  currentCode,
  makeAccountPayload,
  makeEncPrivateKey,
  makePublicKey,
  TEST_DB,
  TEST_TOTP_SECRET,
} from './helpers';
import {
  expectBaseHeaders,
  readJson,
  requestApi,
  requestJson,
  TEST_SETUP_TOKEN,
  TEST_TOTP_ENC_KEY,
} from '../helpers';

interface SetupResponse {
  readonly id: number;
  readonly username: string;
  readonly role: string;
}

function setupRequest(
  body: unknown,
  token: string | null = TEST_SETUP_TOKEN,
): Promise<Response> {
  return requestJson('/api/setup/account', body, {
    headers: token === null ? {} : { 'X-Setup-Token': token },
  });
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/setup', () => {
  it('reports required before bootstrap and closed afterwards', async () => {
    const before = await requestApi('/api/setup');
    expect(before.status).toBe(200);
    expectBaseHeaders(before);
    expect(await readJson(before)).toEqual({ required: true });

    const payload = await makeAccountPayload('alice');
    const created = await setupRequest(payload);
    expect(created.status).toBe(201);

    const after = await requestApi('/api/setup');
    expect(await readJson(after)).toEqual({ required: false });
  });
});

describe('POST /api/setup/account', () => {
  it('creates the bootstrap admin once and initializes server settings', async () => {
    const payload = await makeAccountPayload('alice');
    const response = await setupRequest(payload);

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    expect(await readJson<SetupResponse>(response)).toEqual({
      id: 1,
      username: 'alice',
      role: 'admin',
    });

    const account = await TEST_DB.prepare(
      `SELECT username, role, status, auth_key_hash AS authKeyHash,
              totp_secret_enc AS totpSecretEnc, totp_enabled AS totpEnabled,
              totp_last_step AS totpLastStep
       FROM accounts WHERE id = 1`,
    ).first<{
      username: string;
      role: string;
      status: string;
      authKeyHash: string;
      totpSecretEnc: string;
      totpEnabled: number;
      totpLastStep: number | null;
    }>();

    expect(account?.username).toBe('alice');
    expect(account?.role).toBe('admin');
    expect(account?.status).toBe('active');
    expect(account?.totpEnabled).toBe(1);
    expect(account?.totpLastStep).not.toBeNull();
    expect(account?.authKeyHash).toBe(await sha256Hex(base64ToBytes(payload.authKey) ?? new Uint8Array()));
    expect(account?.totpSecretEnc).not.toContain(TEST_TOTP_SECRET);
    expect(
      await decryptTotpSecret(TEST_TOTP_ENC_KEY, account?.totpSecretEnc ?? ''),
    ).toBe(TEST_TOTP_SECRET);

    const settings = await TEST_DB.prepare('SELECT key, value FROM settings').all<{
      key: string;
      value: string;
    }>();
    const values = new Map(settings.results.map((row) => [row.key, row.value]));
    expect(values.get('server.key_version')).toBe('0');
    expect(values.get('server.rotation_state')).toBe('idle');
    expect(values.get('server.config_version')).toBe('0');
    expect(values.get('server.created_at')).toBeTruthy();

    const second = await setupRequest(await makeAccountPayload('bob'));
    expect(second.status).toBe(403);
    expect(await readJson(second)).toEqual({
      error: { code: 'setup_closed', message: 'Setup is closed' },
    });
  });

  it('lets exactly one of two concurrent setup requests create the admin', async () => {
    const [first, second] = await Promise.all([
      makeAccountPayload('alice'),
      makeAccountPayload('bob'),
    ]);

    const responses = await Promise.all([setupRequest(first), setupRequest(second)]);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 403]);

    const count = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM accounts').first<{
      count: number;
    }>();
    expect(count?.count).toBe(1);
  });

  it('requires the exact setup token', async () => {
    const payload = await makeAccountPayload('alice');

    for (const token of [null, 'wrong-token', '']) {
      const response = await setupRequest(payload, token);
      expect(response.status, String(token)).toBe(403);
      expect(await readJson(response)).toEqual({
        error: { code: 'forbidden', message: 'Forbidden' },
      });
    }

    const count = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM accounts').first<{
      count: number;
    }>();
    expect(count?.count).toBe(0);
  });

  it('verifies the TOTP code before inserting the account', async () => {
    const current = await currentCode();
    const wrongCode = current === '000000' ? '000001' : '000000';
    const payload = { ...(await makeAccountPayload('alice')), totpCode: wrongCode };
    const response = await setupRequest(payload);

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });

    const count = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM accounts').first<{
      count: number;
    }>();
    expect(count?.count).toBe(0);
  });

  it('rejects malformed key material and unknown fields before insert', async () => {
    const base = await makeAccountPayload('alice');

    const invalidBodies = [
      { ...base, publicKey: makePublicKey().slice(0, 100) },
      { ...base, encPrivateKey: makeEncPrivateKey().slice(0, 100) },
      { ...base, salt: 'not-base64' },
      { ...base, authKey: 'not-base64' },
      { ...base, totpSecret: 'not-base32!' },
      { ...base, totpCode: '12345' },
      { ...base, role: 'admin' },
      { ...base, extra: true },
    ];

    for (const body of invalidBodies) {
      const response = await setupRequest(body);
      expect(response.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(await readJson(response)).toEqual({
        error: { code: 'bad_request', message: 'Bad request' },
      });
    }

    const count = await TEST_DB.prepare('SELECT COUNT(*) AS count FROM accounts').first<{
      count: number;
    }>();
    expect(count?.count).toBe(0);
  });
});
