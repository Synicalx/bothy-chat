// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  consumeLoginPending,
  createLoginPending,
  deleteExpiredLoginPending,
  getLoginPending,
  incrementLoginPendingAttempts,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

const CREATED_AT = '2026-12-11T12:00:00.000Z';
const EXPIRES_AT = '2026-12-11T12:05:00.000Z';

async function pending() {
  const account = await createTestAccount();
  const row = await createLoginPending(TEST_DB, {
    id: 'pending-1',
    accountId: account.id,
    createdAt: CREATED_AT,
    expiresAt: EXPIRES_AT,
  });
  return { account, row };
}

describe('login_pending queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates and reads a pending login', async () => {
    const { account, row } = await pending();

    expect(row).toEqual({
      id: 'pending-1',
      accountId: account.id,
      createdAt: CREATED_AT,
      expiresAt: EXPIRES_AT,
      totpAttempts: 0,
      usedAt: null,
    });
    expect(await getLoginPending(TEST_DB, 'pending-1')).toEqual(row);
    expect(await getLoginPending(TEST_DB, 'missing')).toBeNull();
  });

  it('increments the TOTP attempt counter atomically', async () => {
    await pending();

    expect(await incrementLoginPendingAttempts(TEST_DB, 'pending-1')).toBe(1);
    expect(await incrementLoginPendingAttempts(TEST_DB, 'pending-1')).toBe(2);
    expect(
      (expectPresent(await getLoginPending(TEST_DB, 'pending-1'))).totpAttempts,
    ).toBe(2);
    expect(await incrementLoginPendingAttempts(TEST_DB, 'missing')).toBeNull();
  });

  it('consumes an unused, unexpired pending login once', async () => {
    await pending();

    const consumed = expectPresent(
      await consumeLoginPending(
        TEST_DB,
        'pending-1',
        '2026-12-11T12:01:00.000Z',
      ),
    );
    expect(consumed.usedAt).toBe('2026-12-11T12:01:00.000Z');

    expect(
      await consumeLoginPending(
        TEST_DB,
        'pending-1',
        '2026-12-11T12:02:00.000Z',
      ),
    ).toBeNull();
    expect(await incrementLoginPendingAttempts(TEST_DB, 'pending-1')).toBeNull();
  });

  it('refuses to consume an expired pending login', async () => {
    await pending();

    expect(
      await consumeLoginPending(
        TEST_DB,
        'pending-1',
        '2026-12-11T12:05:00.000Z',
      ),
    ).toBeNull();
    expect(
      (expectPresent(await getLoginPending(TEST_DB, 'pending-1'))).usedAt,
    ).toBeNull();
  });

  it('deletes only expired pending rows', async () => {
    const account = await createTestAccount();
    await createLoginPending(TEST_DB, {
      id: 'expired',
      accountId: account.id,
      createdAt: CREATED_AT,
      expiresAt: '2026-12-11T12:01:00.000Z',
    });
    await createLoginPending(TEST_DB, {
      id: 'live',
      accountId: account.id,
      createdAt: CREATED_AT,
      expiresAt: '2026-12-11T13:00:00.000Z',
    });

    expect(
      await deleteExpiredLoginPending(TEST_DB, '2026-12-11T12:05:00.000Z'),
    ).toBe(1);
    expect(await getLoginPending(TEST_DB, 'expired')).toBeNull();
    expect(await getLoginPending(TEST_DB, 'live')).not.toBeNull();
  });
});
