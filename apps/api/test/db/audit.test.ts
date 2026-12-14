// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  AUDIT_ENTRIES_DEFAULT,
  AUDIT_ENTRIES_MAX,
} from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { listAdminAudit, writeAdminAudit } from '../../src/db';
import {
  createTestAccount,
  resetDatabase,
  TEST_DB,
} from './helpers';

describe('admin_audit queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('writes an audit row with nullable detail', async () => {
    const admin = await createTestAccount();

    const row = await writeAdminAudit(TEST_DB, {
      accountId: admin.id,
      action: 'member.role',
      target: 'bob',
      ip: '203.0.113.10',
      createdAt: '2026-12-11T12:00:00.000Z',
    });

    expect(row).toMatchObject({
      accountId: admin.id,
      action: 'member.role',
      target: 'bob',
      ip: '203.0.113.10',
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    expect(row.id).toBeGreaterThan(0);
  });

  it('lists newest first and supports a before-id cursor', async () => {
    const admin = await createTestAccount();
    const first = await writeAdminAudit(TEST_DB, {
      accountId: admin.id,
      action: 'invite.create',
      createdAt: '2026-12-11T12:00:00.000Z',
    });
    const second = await writeAdminAudit(TEST_DB, {
      accountId: admin.id,
      action: 'invite.revoke',
      createdAt: '2026-12-11T12:01:00.000Z',
    });
    const third = await writeAdminAudit(TEST_DB, {
      accountId: admin.id,
      action: 'channel.create',
      createdAt: '2026-12-11T12:02:00.000Z',
    });

    expect(
      (await listAdminAudit(TEST_DB)).map((row) => row.id),
    ).toEqual([third.id, second.id, first.id]);

    expect(
      (
        await listAdminAudit(TEST_DB, { beforeId: third.id, limit: 2 })
      ).map((row) => row.id),
    ).toEqual([second.id, first.id]);

    expect(
      (await listAdminAudit(TEST_DB, { beforeId: first.id })).map((row) => row.id),
    ).toEqual([]);
  });

  it('applies the documented default and maximum limits', async () => {
    const admin = await createTestAccount();
    for (let index = 0; index < AUDIT_ENTRIES_MAX + 5; index += 1) {
      await writeAdminAudit(TEST_DB, {
        accountId: admin.id,
        action: 'member.reset',
        createdAt: '2026-12-11T12:00:00.000Z',
      });
    }

    expect(await listAdminAudit(TEST_DB)).toHaveLength(AUDIT_ENTRIES_DEFAULT);
    expect(
      await listAdminAudit(TEST_DB, { limit: AUDIT_ENTRIES_MAX + 100 }),
    ).toHaveLength(AUDIT_ENTRIES_MAX);
    expect(await listAdminAudit(TEST_DB, { limit: 3 })).toHaveLength(3);
  });
});
