// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { GrantSealsResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { listServerKeysForAccount } from '../../src/db';
import { seedAccount } from '../auth/helpers';
import { resetDatabase } from '../db/helpers';
import { expectBaseHeaders, readJson, requestJson } from '../helpers';
import {
  createSessionFor,
  insertSealFor,
  makeSeal,
  readServerState,
  setServerState,
  TEST_DB,
} from './helpers';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('POST /api/keys', () => {
  it('requires a session', async () => {
    const response = await requestJson('/api/keys', {
      seals: [{ accountId: 1, keyVersion: 1, sealedKey: makeSeal() }],
    });
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('rejects a grant for a version the caller does not hold', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'idle');

    const response = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'forbidden', message: 'Forbidden' },
    });
    expect(await listServerKeysForAccount(TEST_DB, bob.account.id)).toHaveLength(0);
  });

  it('returns not_found when a target account does not exist', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys',
      {
        seals: [{ accountId: 999_999, keyVersion: 1, sealedKey: makeSeal() }],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(404);
    expect(await readJson(response)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
  });

  it('rejects a seal whose suite byte is not xwing-v1', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys',
      {
        seals: [
          {
            accountId: bob.account.id,
            keyVersion: 1,
            sealedKey: makeSeal({ suiteByte: 0x02 }),
          },
        ],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({
      error: { code: 'unsupported_suite', message: 'Unsupported key suite' },
    });
  });

  it('rejects a target whose bundle suite does not match the instance', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);
    await TEST_DB.prepare('UPDATE accounts SET key_suite = ? WHERE id = ?')
      .bind('classic-v1', bob.account.id)
      .run();

    const response = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'unsupported_suite' },
    });
  });

  it('rejects malformed batches before writing anything', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const tooMany = Array.from({ length: 65 }, (_, index) => ({
      accountId: index + 1,
      keyVersion: 1,
      sealedKey: makeSeal(),
    }));

    const bodies: readonly unknown[] = [
      { seals: [] },
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: 'not base64!' },
        ],
      },
      {
        seals: [
          {
            accountId: bob.account.id,
            keyVersion: 1,
            sealedKey: makeSeal({ length: 10 }),
          },
        ],
      },
      {
        seals: [
          {
            accountId: bob.account.id,
            keyVersion: 1,
            sealedKey: makeSeal({ versionByte: 0x01 }),
          },
        ],
      },
      { seals: tooMany },
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      {
        seals: [
          {
            accountId: bob.account.id,
            keyVersion: 1,
            sealedKey: makeSeal(),
            extra: true,
          },
        ],
      },
      { seals: [{ accountId: bob.account.id, keyVersion: 1 }] },
    ];

    for (const body of bodies) {
      const response = await requestJson('/api/keys', body, {
        cookie: session.cookie,
      });
      expect(response.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(await readJson(response)).toMatchObject({
        error: { code: 'bad_request' },
      });
    }

    expect(await listServerKeysForAccount(TEST_DB, bob.account.id)).toHaveLength(0);
  });

  it('skips existing rows and reports written and skipped counts', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(2, 'idle');
    await insertSealFor(admin.account.id, 1);
    await insertSealFor(admin.account.id, 2);
    await insertSealFor(bob.account.id, 1);

    const response = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
          { accountId: bob.account.id, keyVersion: 2, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    expect(await readJson<GrantSealsResponse>(response)).toEqual({
      written: 1,
      skipped: 1,
    });

    const seals = await listServerKeysForAccount(TEST_DB, bob.account.id);
    expect(seals.map((row) => row.keyVersion)).toEqual([1, 2]);
  });

  it('moves granting to idle only once every active member holds the version', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const carol = await seedAccount({ username: 'carol' });
    await seedAccount({ username: 'dave', status: 'disabled' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'granting');
    await insertSealFor(admin.account.id, 1);

    const first = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );
    expect(first.status).toBe(201);
    expect((await readServerState()).rotationState).toBe('granting');

    const second = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: carol.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );
    expect(second.status).toBe(201);
    expect((await readServerState()).rotationState).toBe('idle');
  });

  it('leaves pending untouched when granting seals arrive', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    await setServerState(1, 'pending');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys',
      {
        seals: [
          { accountId: bob.account.id, keyVersion: 1, sealedKey: makeSeal() },
        ],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(201);
    expect((await readServerState()).rotationState).toBe('pending');
  });
});
