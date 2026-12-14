// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createSession,
  deleteSession,
  deleteSessionsForAccount,
  getSession,
  touchSession,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('sessions queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates and reads a session', async () => {
    const account = await createTestAccount();
    const session = await createSession(TEST_DB, {
      id: 'session-1',
      accountId: account.id,
      createdAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2027-01-10T10:00:00.000Z',
      lastSeenAt: '2026-12-11T10:00:00.000Z',
    });

    expect(session).toEqual({
      id: 'session-1',
      accountId: account.id,
      createdAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2027-01-10T10:00:00.000Z',
      lastSeenAt: '2026-12-11T10:00:00.000Z',
    });
    expect(await getSession(TEST_DB, 'session-1')).toEqual(session);
    expect(await getSession(TEST_DB, 'missing')).toBeNull();
  });

  it('touches and deletes one session', async () => {
    const account = await createTestAccount();
    await createSession(TEST_DB, {
      id: 'session-1',
      accountId: account.id,
      createdAt: '2026-12-11T10:00:00.000Z',
      expiresAt: '2027-01-10T10:00:00.000Z',
      lastSeenAt: '2026-12-11T10:00:00.000Z',
    });

    expect(
      await touchSession(
        TEST_DB,
        'session-1',
        '2026-12-11T11:00:00.000Z',
      ),
    ).toBe(true);
    expect(
      (expectPresent(await getSession(TEST_DB, 'session-1'))).lastSeenAt,
    ).toBe('2026-12-11T11:00:00.000Z');

    expect(
      await touchSession(TEST_DB, 'missing', '2026-12-11T11:00:00.000Z'),
    ).toBe(false);
    expect(await deleteSession(TEST_DB, 'session-1')).toBe(true);
    expect(await deleteSession(TEST_DB, 'session-1')).toBe(false);
    expect(await getSession(TEST_DB, 'session-1')).toBeNull();
  });

  it('deletes every session for an account and leaves other accounts alone', async () => {
    const alice = await createTestAccount();
    const bob = await createTestAccount(TEST_DB, { username: 'bob' });

    for (const [id, accountId] of [
      ['alice-1', alice.id],
      ['alice-2', alice.id],
      ['bob-1', bob.id],
    ] as const) {
      await createSession(TEST_DB, {
        id,
        accountId,
        createdAt: '2026-12-11T10:00:00.000Z',
        expiresAt: '2027-01-10T10:00:00.000Z',
        lastSeenAt: '2026-12-11T10:00:00.000Z',
      });
    }

    expect(await deleteSessionsForAccount(TEST_DB, alice.id)).toBe(2);
    expect(await getSession(TEST_DB, 'alice-1')).toBeNull();
    expect(await getSession(TEST_DB, 'alice-2')).toBeNull();
    expect(await getSession(TEST_DB, 'bob-1')).not.toBeNull();
  });
});
