// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { KEY_SUITE } from '@bothy/shared/config';
import { env } from 'cloudflare:test';

import { createAccount, createChannel } from '../../src/db';
import type {
  AccountRow,
  ChannelRow,
  CreateAccountInput,
  CreateChannelInput,
} from '../../src/db';
import migrationSql from '../../../../migrations/0001_init.sql?raw';

export const TEST_DB: D1Database = env.DB;

export const TEST_NOW = '2026-12-11T12:00:00.000Z';

const DROP_ALL_SQL = `
DROP TABLE IF EXISTS rate_limits;
DROP TABLE IF EXISTS push_subscriptions;
DROP TABLE IF EXISTS media;
DROP TABLE IF EXISTS admin_audit;
DROP TABLE IF EXISTS password_resets;
DROP TABLE IF EXISTS login_pending;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS invites;
DROP TABLE IF EXISTS server_keys;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS channels;
DROP TABLE IF EXISTS accounts;
`;

/**
 * Split a migration into individual statements. The committed migration has no
 * semicolons inside string literals, so a simple split is safe; comments are
 * stripped because D1's `exec` treats a leading comment as a statement.
 */
function migrationStatements(sql: string): string[] {
  return sql
    .split(';')
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((statement) => statement.length > 0);
}

/**
 * Rebuild the schema for a test. Dropping first makes the reset independent of
 * the runner's per-test storage isolation and of any previous fixture data.
 */
export async function resetDatabase(db: D1Database = TEST_DB): Promise<void> {
  await db.exec(DROP_ALL_SQL);
  for (const statement of migrationStatements(migrationSql)) {
    await db.prepare(statement).run();
  }
}

const BASE_ACCOUNT: CreateAccountInput = {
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
};

export async function createTestAccount(
  db: D1Database = TEST_DB,
  overrides: Partial<CreateAccountInput> = {},
): Promise<AccountRow> {
  return createAccount(db, { ...BASE_ACCOUNT, ...overrides });
}

const BASE_CHANNEL: Omit<CreateChannelInput, 'createdBy'> = {
  name: 'general',
  topic: null,
  position: 0,
  createdAt: '2026-12-11T10:00:00.000Z',
  updatedAt: '2026-12-11T10:00:00.000Z',
};

export async function createTestChannel(
  createdBy: number,
  db: D1Database = TEST_DB,
  overrides: Partial<CreateChannelInput> = {},
): Promise<ChannelRow> {
  return createChannel(db, {
    ...BASE_CHANNEL,
    createdBy,
    ...overrides,
  });
}

export function bytes(...values: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length);
  new Uint8Array(buffer).set(values);
  return buffer;
}

export function bytesOf(value: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(value));
}

export function expectPresent<T>(value: T | null): T {
  if (value === null) {
    throw new Error('Expected a database row, got null');
  }
  return value;
}
