// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { KEY_SUITE } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createAccount,
  getAccountById,
  getAccountByUsername,
  listAccounts,
  setAccountTotpLastStep,
  updateAccountPassword,
  updateAccountRole,
  updateAccountStatus,
  updateAccountTotp,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('accounts queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates an account with camelCase aliases and defaults', async () => {
    const account = await createTestAccount();

    expect(account).toMatchObject({
      username: 'alice',
      role: 'admin',
      status: 'active',
      salt: 'c2FsdA==',
      authKeyHash: 'auth-key-hash',
      keySuite: KEY_SUITE,
      publicKey: 'public-key',
      encPrivateKey: 'enc-private-key',
      totpSecretEnc: 'totp-secret-enc',
      totpEnabled: 0,
      totpLastStep: null,
      avatarMediaId: null,
      createdAt: '2026-12-11T10:00:00.000Z',
      passwordChangedAt: null,
    });
    expect(account.id).toBeGreaterThan(0);
  });

  it('applies member/active defaults when omitted', async () => {
    const account = await createAccount(TEST_DB, {
      username: 'bob',
      salt: 'salt',
      authKeyHash: 'hash',
      keySuite: KEY_SUITE,
      publicKey: 'public',
      encPrivateKey: 'private',
      totpSecretEnc: 'totp',
      createdAt: '2026-12-11T10:00:00.000Z',
    });

    expect(account.role).toBe('member');
    expect(account.status).toBe('active');
    expect(account.totpEnabled).toBe(0);
  });

  it('looks accounts up by id and username', async () => {
    const account = await createTestAccount();

    expect(await getAccountById(TEST_DB, account.id)).toEqual(account);
    expect(await getAccountByUsername(TEST_DB, 'alice')).toEqual(account);
    expect(await getAccountById(TEST_DB, 999_999)).toBeNull();
    expect(await getAccountByUsername(TEST_DB, 'nobody')).toBeNull();
  });

  it('filters by status and orders by id', async () => {
    const active = await createTestAccount();
    const disabled = await createTestAccount(TEST_DB, {
      username: 'bob',
      status: 'disabled',
    });
    await createTestAccount(TEST_DB, { username: 'carol' });

    const all = await listAccounts(TEST_DB);
    expect(all.map((row) => row.username)).toEqual(['alice', 'bob', 'carol']);

    const activeOnly = await listAccounts(TEST_DB, { status: 'active' });
    expect(activeOnly.map((row) => row.username)).toEqual(['alice', 'carol']);

    const disabledOnly = await listAccounts(TEST_DB, { status: 'disabled' });
    expect(disabledOnly).toEqual([disabled]);
    expect(disabledOnly[0]?.id).not.toBe(active.id);

    const limited = await listAccounts(TEST_DB, { limit: 1 });
    expect(limited.map((row) => row.username)).toEqual(['alice']);
  });

  it('updates status and role', async () => {
    const account = await createTestAccount();

    const disabled = expectPresent(
      await updateAccountStatus(TEST_DB, account.id, 'disabled'),
    );
    expect(disabled.status).toBe('disabled');

    const member = expectPresent(
      await updateAccountRole(TEST_DB, account.id, 'member'),
    );
    expect(member.role).toBe('member');

    expect(await updateAccountStatus(TEST_DB, 999_999, 'disabled')).toBeNull();
  });

  it('updates the password verifier and password timestamp', async () => {
    const account = await createTestAccount();

    const updated = expectPresent(
      await updateAccountPassword(TEST_DB, account.id, {
        salt: 'bmV3LXNhbHQ=',
        authKeyHash: 'new-hash',
        passwordChangedAt: '2026-12-11T11:00:00.000Z',
      }),
    );

    expect(updated.salt).toBe('bmV3LXNhbHQ=');
    expect(updated.authKeyHash).toBe('new-hash');
    expect(updated.passwordChangedAt).toBe('2026-12-11T11:00:00.000Z');
  });

  it('updates TOTP material and the replay step independently', async () => {
    const account = await createTestAccount();

    const enabled = expectPresent(
      await updateAccountTotp(TEST_DB, account.id, {
        totpSecretEnc: 'new-totp-secret',
        totpEnabled: 1,
        totpLastStep: 100,
      }),
    );
    expect(enabled.totpEnabled).toBe(1);
    expect(enabled.totpSecretEnc).toBe('new-totp-secret');
    expect(enabled.totpLastStep).toBe(100);

    const stepped = expectPresent(
      await setAccountTotpLastStep(TEST_DB, account.id, 101),
    );
    expect(stepped.totpLastStep).toBe(101);
    expect(stepped.totpEnabled).toBe(1);
    expect(stepped.totpSecretEnc).toBe('new-totp-secret');

    // Replayed and stale steps must not overwrite the accepted step.
    expect(await setAccountTotpLastStep(TEST_DB, account.id, 101)).toBeNull();
    expect(await setAccountTotpLastStep(TEST_DB, account.id, 100)).toBeNull();
    expect(await getAccountById(TEST_DB, account.id)).toMatchObject({
      totpLastStep: 101,
    });
  });

  it('enforces unique usernames', async () => {
    await createTestAccount();

    await expect(createTestAccount()).rejects.toThrow();
    expect(await listAccounts(TEST_DB)).toHaveLength(1);
  });
});
