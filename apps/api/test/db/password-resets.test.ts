// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createPasswordReset,
  deleteExpiredPasswordResets,
  deletePasswordResetsForAccount,
  deleteUnusedPasswordResetsForAccount,
  getPasswordReset,
  markPasswordResetUsed,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

const CREATED_AT = '2026-12-11T12:00:00.000Z';
const EXPIRES_AT = '2026-12-12T12:00:00.000Z';

async function resetRow() {
  const admin = await createTestAccount();
  const user = await createTestAccount(TEST_DB, { username: 'bob' });
  const row = await createPasswordReset(TEST_DB, {
    id: 'reset-1',
    accountId: user.id,
    createdBy: admin.id,
    createdAt: CREATED_AT,
    expiresAt: EXPIRES_AT,
  });
  return { admin, user, row };
}

describe('password_resets queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates and reads a reset token row', async () => {
    const { admin, user, row } = await resetRow();

    expect(row).toEqual({
      id: 'reset-1',
      accountId: user.id,
      createdBy: admin.id,
      createdAt: CREATED_AT,
      expiresAt: EXPIRES_AT,
      usedAt: null,
    });
    expect(await getPasswordReset(TEST_DB, 'reset-1')).toEqual(row);
    expect(await getPasswordReset(TEST_DB, 'missing')).toBeNull();
  });

  it('marks a reset used once and refuses expired resets', async () => {
    await resetRow();

    const used = expectPresent(
      await markPasswordResetUsed(
        TEST_DB,
        'reset-1',
        '2026-12-11T13:00:00.000Z',
      ),
    );
    expect(used.usedAt).toBe('2026-12-11T13:00:00.000Z');
    expect(
      await markPasswordResetUsed(
        TEST_DB,
        'reset-1',
        '2026-12-11T13:01:00.000Z',
      ),
    ).toBeNull();

    const user = expectPresent(await getPasswordReset(TEST_DB, 'reset-1'));
    expect(user.usedAt).toBe('2026-12-11T13:00:00.000Z');
  });

  it('refuses to mark an expired reset used', async () => {
    await resetRow();

    expect(
      await markPasswordResetUsed(
        TEST_DB,
        'reset-1',
        '2026-12-12T12:00:00.000Z',
      ),
    ).toBeNull();
    expect(
      (expectPresent(await getPasswordReset(TEST_DB, 'reset-1'))).usedAt,
    ).toBeNull();
  });

  it('deletes unused resets for one account without touching used or other accounts', async () => {
    const { user } = await resetRow();
    const admin = await createTestAccount(TEST_DB, { username: 'admin-2' });
    await createPasswordReset(TEST_DB, {
      id: 'reset-used',
      accountId: user.id,
      createdBy: admin.id,
      createdAt: CREATED_AT,
      expiresAt: EXPIRES_AT,
    });
    await markPasswordResetUsed(
      TEST_DB,
      'reset-used',
      '2026-12-11T13:00:00.000Z',
    );
    await createPasswordReset(TEST_DB, {
      id: 'reset-other',
      accountId: admin.id,
      createdBy: admin.id,
      createdAt: CREATED_AT,
      expiresAt: EXPIRES_AT,
    });

    expect(await deleteUnusedPasswordResetsForAccount(TEST_DB, user.id)).toBe(1);
    expect(await getPasswordReset(TEST_DB, 'reset-1')).toBeNull();
    expect(await getPasswordReset(TEST_DB, 'reset-used')).not.toBeNull();
    expect(await getPasswordReset(TEST_DB, 'reset-other')).not.toBeNull();
  });

  it('deletes all resets for an account and expired rows globally', async () => {
    const { admin, user } = await resetRow();
    await createPasswordReset(TEST_DB, {
      id: 'reset-2',
      accountId: user.id,
      createdBy: admin.id,
      createdAt: CREATED_AT,
      expiresAt: '2026-12-11T12:30:00.000Z',
    });

    expect(
      await deleteExpiredPasswordResets(TEST_DB, '2026-12-11T13:00:00.000Z'),
    ).toBe(1);
    expect(await getPasswordReset(TEST_DB, 'reset-2')).toBeNull();

    expect(await deletePasswordResetsForAccount(TEST_DB, user.id)).toBe(1);
    expect(await getPasswordReset(TEST_DB, 'reset-1')).toBeNull();
  });
});
