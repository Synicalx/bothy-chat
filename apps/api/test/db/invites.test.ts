// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createInvite,
  getInviteByCodeHash,
  getInviteById,
  hasActiveInvites,
  listActiveInvites,
  listInvites,
  markInviteUsed,
  revokeInvite,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

const BASE_INVITE = {
  id: 'invite-1',
  codeHash: 'hash-1',
  createdAt: '2026-12-11T10:00:00.000Z',
  expiresAt: '2026-12-18T10:00:00.000Z',
};

describe('invites queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('creates and looks up invites by id and code hash', async () => {
    const admin = await createTestAccount();
    const invite = await createInvite(TEST_DB, {
      ...BASE_INVITE,
      createdBy: admin.id,
    });

    expect(invite).toMatchObject({
      id: 'invite-1',
      codeHash: 'hash-1',
      createdBy: admin.id,
      usedBy: null,
      usedAt: null,
      revokedAt: null,
    });

    expect(await getInviteById(TEST_DB, invite.id)).toEqual(invite);
    expect(await getInviteByCodeHash(TEST_DB, invite.codeHash)).toEqual(invite);
    expect(await getInviteById(TEST_DB, 'missing')).toBeNull();
    expect(await getInviteByCodeHash(TEST_DB, 'missing')).toBeNull();
  });

  it('marks an invite used exactly once', async () => {
    const admin = await createTestAccount();
    const user = await createTestAccount(TEST_DB, { username: 'bob' });
    await createInvite(TEST_DB, { ...BASE_INVITE, createdBy: admin.id });

    const used = expectPresent(
      await markInviteUsed(
        TEST_DB,
        'invite-1',
        user.id,
        '2026-12-11T12:00:00.000Z',
      ),
    );
    expect(used.usedBy).toBe(user.id);
    expect(used.usedAt).toBe('2026-12-11T12:00:00.000Z');

    expect(
      await markInviteUsed(
        TEST_DB,
        'invite-1',
        user.id,
        '2026-12-11T12:01:00.000Z',
      ),
    ).toBeNull();
  });

  it('revokes an unused invite and refuses to revoke a used one', async () => {
    const admin = await createTestAccount();
    const user = await createTestAccount(TEST_DB, { username: 'bob' });
    await createInvite(TEST_DB, { ...BASE_INVITE, createdBy: admin.id });

    const revoked = expectPresent(
      await revokeInvite(
        TEST_DB,
        'invite-1',
        '2026-12-11T11:00:00.000Z',
      ),
    );
    expect(revoked.revokedAt).toBe('2026-12-11T11:00:00.000Z');
    expect(
      await revokeInvite(TEST_DB, 'invite-1', '2026-12-11T11:01:00.000Z'),
    ).toBeNull();
    expect(
      await markInviteUsed(
        TEST_DB,
        'invite-1',
        user.id,
        '2026-12-11T12:00:00.000Z',
      ),
    ).toBeNull();
  });

  it('lists invites newest first and filters active ones', async () => {
    const admin = await createTestAccount();
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'old',
      codeHash: 'hash-old',
      createdBy: admin.id,
      createdAt: '2026-12-11T09:00:00.000Z',
      expiresAt: '2026-12-18T09:00:00.000Z',
    });
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'used',
      codeHash: 'hash-used',
      createdBy: admin.id,
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'expired',
      codeHash: 'hash-expired',
      createdBy: admin.id,
      createdAt: '2026-12-11T11:00:00.000Z',
      expiresAt: '2026-12-11T11:30:00.000Z',
    });

    await markInviteUsed(
      TEST_DB,
      'used',
      admin.id,
      '2026-12-11T12:00:00.000Z',
    );

    expect(
      (await listInvites(TEST_DB)).map((invite) => invite.id),
    ).toEqual(['expired', 'used', 'old']);

    expect(
      (
        await listActiveInvites(TEST_DB, '2026-12-11T12:00:00.000Z')
      ).map((invite) => invite.id),
    ).toEqual(['old']);

    expect(await hasActiveInvites(TEST_DB, '2026-12-11T12:00:00.000Z')).toBe(true);
    expect(await hasActiveInvites(TEST_DB, '2026-12-20T00:00:00.000Z')).toBe(false);
  });

  it('reports no active invites for used, revoked, and expired rows', async () => {
    const admin = await createTestAccount();
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'used',
      codeHash: 'hash-used',
      createdBy: admin.id,
    });
    await markInviteUsed(
      TEST_DB,
      'used',
      admin.id,
      '2026-12-11T11:00:00.000Z',
    );
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'revoked',
      codeHash: 'hash-revoked',
      createdBy: admin.id,
    });
    await revokeInvite(TEST_DB, 'revoked', '2026-12-11T11:00:00.000Z');
    await createInvite(TEST_DB, {
      ...BASE_INVITE,
      id: 'expired',
      codeHash: 'hash-expired',
      createdBy: admin.id,
      expiresAt: '2026-12-11T11:30:00.000Z',
    });

    expect(await hasActiveInvites(TEST_DB, '2026-12-11T12:00:00.000Z')).toBe(false);
  });

  it('enforces unique invite ids and code hashes', async () => {
    const admin = await createTestAccount();
    await createInvite(TEST_DB, { ...BASE_INVITE, createdBy: admin.id });

    await expect(
      createInvite(TEST_DB, {
        ...BASE_INVITE,
        id: 'invite-2',
        createdBy: admin.id,
      }),
    ).rejects.toThrow();

    await expect(
      createInvite(TEST_DB, {
        ...BASE_INVITE,
        id: 'invite-1',
        codeHash: 'hash-2',
        createdBy: admin.id,
      }),
    ).rejects.toThrow();

    expect(await listInvites(TEST_DB)).toHaveLength(1);
  });
});
