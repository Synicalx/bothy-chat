// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { env } from 'cloudflare:test';

import { createChannel, type ChannelRow, type CreateChannelInput } from '../../src/db';
import { createSessionFor } from '../admin/helpers';
import { seedAccount, type SeededAccount } from '../auth/helpers';

export const TEST_DB: D1Database = env.DB;

export interface ChannelFixture extends SeededAccount {
  readonly cookie: string;
}

export async function adminFixture(
  username = 'admin',
): Promise<ChannelFixture> {
  const seeded = await seedAccount({ username, role: 'admin' });
  const session = await createSessionFor(seeded.account);
  return { ...seeded, cookie: session.cookie };
}

export async function memberFixture(
  username = 'alice',
): Promise<ChannelFixture> {
  const seeded = await seedAccount({ username });
  const session = await createSessionFor(seeded.account);
  return { ...seeded, cookie: session.cookie };
}

const FIXTURE_NOW = '2026-12-11T10:00:00.000Z';

export async function createFixtureChannel(
  createdBy: number,
  overrides: Partial<Omit<CreateChannelInput, 'createdBy'>> = {},
): Promise<ChannelRow> {
  return createChannel(TEST_DB, {
    name: 'general',
    topic: null,
    position: 0,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
    createdBy,
    ...overrides,
  });
}

export async function configVersion(): Promise<number> {
  const row = await TEST_DB.prepare(
    `SELECT value FROM settings WHERE key = 'server.config_version'`,
  ).first<{ value: string }>();
  return row === null ? 0 : Number(row.value);
}

export interface AuditRow {
  readonly accountId: number;
  readonly action: string;
  readonly target: string | null;
  readonly ip: string | null;
}

export async function auditRows(): Promise<AuditRow[]> {
  const result = await TEST_DB.prepare(
    `SELECT account_id AS accountId, action, target, ip
     FROM admin_audit ORDER BY id ASC`,
  ).all<AuditRow>();
  return result.results;
}
