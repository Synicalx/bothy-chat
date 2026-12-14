// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { seedAccount } from '../auth/helpers';
import { resetDatabase } from '../db/helpers';
import { expectBaseHeaders, readJson, requestApi } from '../helpers';
import {
  createSessionFor,
  insertSealFor,
  setServerState,
  TEST_DB,
} from './helpers';
import type { KeysPendingResponse, KeysResponse } from '@bothy/shared';

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('GET /api/keys', () => {
  it('requires a session', async () => {
    const response = await requestApi('/api/keys');
    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('returns the bootstrap state and no seals for a fresh account', async () => {
    const seeded = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(seeded.account);

    const response = await requestApi('/api/keys', { cookie: session.cookie });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);

    const body = await readJson<KeysResponse>(response);
    expect(body).toEqual({
      keyVersion: 0,
      rotationState: 'idle',
      keySuite: 'xwing-v1',
      encPrivateKey: seeded.account.encPrivateKey,
      seals: [],
    });
  });

  it('returns every seal for the caller ordered by version', async () => {
    const seeded = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(seeded.account);

    const sealTwo = await insertSealFor(seeded.account.id, 2);
    const sealOne = await insertSealFor(seeded.account.id, 1);
    await setServerState(2, 'idle');

    const response = await requestApi('/api/keys', { cookie: session.cookie });
    expect(response.status).toBe(200);

    const body = await readJson<KeysResponse>(response);
    expect(body.keyVersion).toBe(2);
    expect(body.rotationState).toBe('idle');
    expect(body.seals).toEqual([
      { keyVersion: 1, sealedKey: sealOne },
      { keyVersion: 2, sealedKey: sealTwo },
    ]);
  });

  it('never returns another account seal', async () => {
    const alice = await seedAccount({ username: 'alice' });
    const bob = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(alice.account);

    const bobSeal = await insertSealFor(bob.account.id, 1);
    const aliceSeal = await insertSealFor(alice.account.id, 1);

    const response = await requestApi('/api/keys', { cookie: session.cookie });
    const body = await readJson<KeysResponse>(response);
    expect(body.seals).toEqual([{ keyVersion: 1, sealedKey: aliceSeal }]);
    expect(body.seals[0]?.sealedKey).not.toBe(bobSeal);
  });
});

describe('GET /api/keys/pending', () => {
  it('requires a session', async () => {
    const response = await requestApi('/api/keys/pending');
    expect(response.status).toBe(401);
  });

  it('lists active members and their missing versions, omitting unheld versions', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const bob = await seedAccount({ username: 'bob' });
    const carol = await seedAccount({ username: 'carol' });
    const dave = await seedAccount({ username: 'dave', status: 'disabled' });
    const session = await createSessionFor(carol.account);

    // Admin holds 1 and 2; Bob holds 1; Dave is disabled but holds 9, which no
    // active member holds, so version 9 must never appear.
    await insertSealFor(admin.account.id, 1);
    await insertSealFor(admin.account.id, 2);
    await insertSealFor(bob.account.id, 1);
    await insertSealFor(dave.account.id, 9);
    await setServerState(2, 'idle');

    const response = await requestApi('/api/keys/pending', {
      cookie: session.cookie,
    });
    expect(response.status).toBe(200);
    expectBaseHeaders(response);

    const body = await readJson<KeysPendingResponse>(response);
    expect(body.keyVersion).toBe(2);
    expect(body.members).toEqual([
      {
        id: admin.account.id,
        publicKey: admin.account.publicKey,
        keySuite: 'xwing-v1',
        missingVersions: [],
      },
      {
        id: bob.account.id,
        publicKey: bob.account.publicKey,
        keySuite: 'xwing-v1',
        missingVersions: [2],
      },
      {
        id: carol.account.id,
        publicKey: carol.account.publicKey,
        keySuite: 'xwing-v1',
        missingVersions: [1, 2],
      },
    ]);
  });

  it('never lists a disabled account', async () => {
    const dave = await seedAccount({ username: 'dave', status: 'disabled' });
    const alice = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(alice.account);

    const response = await requestApi('/api/keys/pending', {
      cookie: session.cookie,
    });
    const body = await readJson<KeysPendingResponse>(response);

    expect(body.members.map((member) => member.id)).toEqual([alice.account.id]);
    expect(body.members.map((member) => member.id)).not.toContain(dave.account.id);
  });
});
