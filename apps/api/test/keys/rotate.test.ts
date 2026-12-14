// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { RotateKeysResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { getRotationState, getServerKey, rotateServerKeysBatch } from '../../src/db';
import { seedAccount, type SeededAccount } from '../auth/helpers';
import { resetDatabase } from '../db/helpers';
import { expectBaseHeaders, readJson, requestJson } from '../helpers';
import {
  countSeals,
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

interface Fixture {
  readonly admin: SeededAccount;
  readonly bob: SeededAccount;
  readonly cookie: string;
}

async function fixture(): Promise<Fixture> {
  const admin = await seedAccount({ username: 'admin', role: 'admin' });
  const bob = await seedAccount({ username: 'bob' });
  const session = await createSessionFor(admin.account);
  return { admin, bob, cookie: session.cookie };
}

describe('POST /api/keys/rotate', () => {
  it('requires a session', async () => {
    const response = await requestJson('/api/keys/rotate', {
      fromVersion: 0,
      toVersion: 1,
      seals: [{ accountId: 1, sealedKey: makeSeal() }],
    });
    expect(response.status).toBe(401);
  });

  it('bootstraps version 1 for the admin fromVersion 0', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);
    await setServerState(0, 'idle');
    const sealedKey = makeSeal();

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 0,
        toVersion: 1,
        seals: [{ accountId: admin.account.id, sealedKey }],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(200);
    expectBaseHeaders(response);
    expect(await readJson<RotateKeysResponse>(response)).toEqual({
      keyVersion: 1,
      rotationState: 'idle',
    });
    expect(await readServerState()).toEqual({
      keyVersion: 1,
      rotationState: 'idle',
    });
    expect((await getServerKey(TEST_DB, admin.account.id, 1))?.sealedKey).toBe(
      sealedKey,
    );
  });

  it('refuses the fromVersion 0 bootstrap for a non-admin', async () => {
    const member = await seedAccount({ username: 'member' });
    const session = await createSessionFor(member.account);
    await setServerState(0, 'idle');

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 0,
        toVersion: 1,
        seals: [{ accountId: member.account.id, sealedKey: makeSeal() }],
      },
      { cookie: session.cookie },
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'forbidden', message: 'Forbidden' },
    });
    expect(await countSeals(1)).toBe(0);
  });

  it('requires the caller own account in the seal set', async () => {
    const { bob, cookie } = await fixture();
    await setServerState(1, 'idle');

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [{ accountId: bob.account.id, sealedKey: makeSeal() }],
      },
      { cookie },
    );

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'bad_request' },
    });
  });

  it('requires the caller to hold fromVersion', async () => {
    const { admin, bob, cookie } = await fixture();
    await setServerState(1, 'idle');

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: makeSeal() },
          { accountId: bob.account.id, sealedKey: makeSeal() },
        ],
      },
      { cookie },
    );

    expect(response.status).toBe(403);
    expect(await readJson(response)).toEqual({
      error: { code: 'forbidden', message: 'Forbidden' },
    });
    expect(await countSeals(2)).toBe(0);
  });

  it('requires toVersion to equal fromVersion + 1', async () => {
    const { admin, cookie } = await fixture();
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 3,
        seals: [{ accountId: admin.account.id, sealedKey: makeSeal() }],
      },
      { cookie },
    );

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'bad_request' },
    });
  });

  it('writes every supplied seal and settles to idle when coverage is complete', async () => {
    const { admin, bob, cookie } = await fixture();
    await seedAccount({ username: 'dave', status: 'disabled' });
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const adminSeal = makeSeal();
    const bobSeal = makeSeal();
    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: adminSeal },
          { accountId: bob.account.id, sealedKey: bobSeal },
        ],
      },
      { cookie },
    );

    expect(response.status).toBe(200);
    expect(await readJson<RotateKeysResponse>(response)).toEqual({
      keyVersion: 2,
      rotationState: 'idle',
    });
    expect((await getServerKey(TEST_DB, admin.account.id, 2))?.sealedKey).toBe(
      adminSeal,
    );
    expect((await getServerKey(TEST_DB, bob.account.id, 2))?.sealedKey).toBe(
      bobSeal,
    );
    expect(await countSeals(2)).toBe(2);
  });

  it('settles to granting when an active member is missing the new version', async () => {
    const { admin, cookie } = await fixture();
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [{ accountId: admin.account.id, sealedKey: makeSeal() }],
      },
      { cookie },
    );

    expect(response.status).toBe(200);
    expect(await readJson<RotateKeysResponse>(response)).toEqual({
      keyVersion: 2,
      rotationState: 'granting',
    });
    expect((await readServerState()).rotationState).toBe('granting');
  });

  it('returns conflict and writes no seals when another client already moved the version', async () => {
    const { admin, bob, cookie } = await fixture();
    await setServerState(2, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: makeSeal() },
          { accountId: bob.account.id, sealedKey: makeSeal() },
        ],
      },
      { cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({
      error: { code: 'conflict', message: 'Conflict' },
    });
    expect(await readServerState()).toEqual({
      keyVersion: 2,
      rotationState: 'idle',
    });
    expect(await countSeals(2)).toBe(0);
  });

  it('returns conflict when the bootstrap version was already claimed', async () => {
    const { admin, cookie } = await fixture();
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const response = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 0,
        toVersion: 1,
        seals: [{ accountId: admin.account.id, sealedKey: makeSeal() }],
      },
      { cookie },
    );

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({ error: { code: 'conflict' } });
  });

  it('rejects an unknown target, a suite mismatch, and duplicate account ids', async () => {
    const { admin, bob, cookie } = await fixture();
    await setServerState(1, 'idle');
    await insertSealFor(admin.account.id, 1);

    const unknown = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: makeSeal() },
          { accountId: 999_999, sealedKey: makeSeal() },
        ],
      },
      { cookie },
    );
    expect(unknown.status).toBe(404);

    const badSuite = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: makeSeal() },
          {
            accountId: bob.account.id,
            sealedKey: makeSeal({ suiteByte: 0x02 }),
          },
        ],
      },
      { cookie },
    );
    expect(badSuite.status).toBe(400);
    expect(await readJson(badSuite)).toMatchObject({
      error: { code: 'unsupported_suite' },
    });

    const duplicate = await requestJson(
      '/api/keys/rotate',
      {
        fromVersion: 1,
        toVersion: 2,
        seals: [
          { accountId: admin.account.id, sealedKey: makeSeal() },
          { accountId: admin.account.id, sealedKey: makeSeal() },
        ],
      },
      { cookie },
    );
    expect(duplicate.status).toBe(400);
    expect(await countSeals(2)).toBe(0);
  });
});

describe('rotateServerKeysBatch', () => {
  it('lets exactly one caller win and the loser writes no seals', async () => {
    const alice = await seedAccount({ username: 'alice', role: 'admin' });
    const carol = await seedAccount({ username: 'carol' });
    await setServerState(1, 'idle');

    const winnerSeal = makeSeal();
    const first = await rotateServerKeysBatch(TEST_DB, {
      fromVersion: 1,
      toVersion: 2,
      seals: [
        {
          accountId: alice.account.id,
          keyVersion: 2,
          sealedKey: winnerSeal,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(first).toBe(true);
    expect(await getRotationState(TEST_DB)).toBe('granting');

    const loserSeal = makeSeal();
    const second = await rotateServerKeysBatch(TEST_DB, {
      fromVersion: 1,
      toVersion: 2,
      seals: [
        {
          accountId: alice.account.id,
          keyVersion: 2,
          sealedKey: loserSeal,
          createdAt: new Date().toISOString(),
        },
        {
          accountId: carol.account.id,
          keyVersion: 2,
          sealedKey: makeSeal(),
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(second).toBe(false);

    // The winner's seal stands and the loser wrote nothing for the member it
    // tried to add. The temporary rotation marker never survives the batch.
    expect((await getServerKey(TEST_DB, alice.account.id, 2))?.sealedKey).toBe(
      winnerSeal,
    );
    expect(await getServerKey(TEST_DB, carol.account.id, 2)).toBeNull();
    expect(await getRotationState(TEST_DB)).toBe('granting');
  });
});
