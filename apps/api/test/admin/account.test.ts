// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { base64ToBytes, sha256Hex } from '../../src/crypto';
import { getAccountById } from '../../src/db';
import { resetDatabase } from '../db/helpers';
import {
  makeAuthKey,
  makeEncPrivateKey,
  makeSalt,
  seedAccount,
  TEST_DB,
} from '../auth/helpers';
import {
  makeEnv,
  readJson,
  requestApi,
} from '../helpers';
import { createSessionFor, jsonMutation } from './helpers';

function passwordBody(currentAuthKey: string): Record<string, string> {
  return {
    currentAuthKey,
    salt: makeSalt(),
    authKey: makeAuthKey(),
    encPrivateKey: makeEncPrivateKey(),
  };
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('POST /api/account/password', () => {
  it('requires a session', async () => {
    const response = await jsonMutation('/api/account/password', passwordBody(makeAuthKey()));
    expect(response.status).toBe(401);
    expect(await readJson(response)).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('returns not_enabled when ALLOW_SELF_PASSWORD_CHANGE is false', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(seeded.account);
    const body = passwordBody(seeded.authKey);

    const response = await jsonMutation('/api/account/password', body, {
      cookie: session.cookie,
      env: makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'false' }),
    });

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'not_enabled', message: 'Feature is not enabled' },
    });
    expect((await getAccountById(TEST_DB, seeded.account.id))?.salt).toBe(
      seeded.account.salt,
    );
  });

  it('verifies currentAuthKey before changing anything', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(seeded.account);
    const body = passwordBody(makeAuthKey());

    const response = await jsonMutation('/api/account/password', body, {
      cookie: session.cookie,
      env: makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'true' }),
    });

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'invalid_credentials', message: 'Username or password is incorrect' },
    });
    const row = await getAccountById(TEST_DB, seeded.account.id);
    expect(row?.salt).toBe(seeded.account.salt);
    expect(row?.authKeyHash).toBe(seeded.account.authKeyHash);
  });

  it('updates salt, auth key hash, and wrapped private key, keeping TOTP unchanged', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(seeded.account);
    const body = passwordBody(seeded.authKey);

    const response = await jsonMutation('/api/account/password', body, {
      cookie: session.cookie,
      env: makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'true' }),
    });

    expect(response.status).toBe(204);

    const row = await getAccountById(TEST_DB, seeded.account.id);
    expect(row?.salt).toBe(body.salt);
    expect(row?.authKeyHash).toBe(
      await sha256Hex(base64ToBytes(body.authKey ?? '') ?? new Uint8Array()),
    );
    expect(row?.encPrivateKey).toBe(body.encPrivateKey);
    expect(row?.passwordChangedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(row?.totpSecretEnc).toBe(seeded.account.totpSecretEnc);
    expect(row?.totpLastStep).toBe(seeded.account.totpLastStep);
  });

  it('drops every other session but keeps the current one', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const current = await createSessionFor(seeded.account);
    const other = await createSessionFor(seeded.account);

    const response = await jsonMutation(
      '/api/account/password',
      passwordBody(seeded.authKey),
      { cookie: current.cookie, env: makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'true' }) },
    );
    expect(response.status).toBe(204);

    expect((await requestApi('/api/session', { cookie: other.cookie })).status).toBe(401);
    expect((await requestApi('/api/session', { cookie: current.cookie })).status).toBe(200);
  });

  it('rejects unknown fields and malformed key material', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(seeded.account);
    const env = makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'true' });
    const body = passwordBody(seeded.authKey);

    for (const invalid of [
      { ...body, username: 'alice' },
      { ...body, salt: 'not-base64' },
      { ...body, authKey: 'not-base64' },
      { ...body, encPrivateKey: 'not-base64' },
    ]) {
      const response = await jsonMutation('/api/account/password', invalid, {
        cookie: session.cookie,
        env,
      });
      expect(response.status).toBe(400);
    }
  });
});
