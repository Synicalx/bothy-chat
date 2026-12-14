// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase, TEST_DB } from './helpers';

interface SchemaRow {
  readonly name: string;
}

async function namesOf(type: 'table' | 'index'): Promise<string[]> {
  const result = await TEST_DB.prepare(
    `SELECT name FROM sqlite_master
     WHERE type = ? AND name NOT LIKE 'sqlite_%'
     ORDER BY name ASC`,
  )
    .bind(type)
    .all<SchemaRow>();

  return result.results.map((row) => row.name);
}

describe('0001_init.sql', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('applies every table from the data model', async () => {
    expect(await namesOf('table')).toEqual([
      'accounts',
      'admin_audit',
      'channels',
      'invites',
      'login_pending',
      'media',
      'messages',
      'password_resets',
      'push_subscriptions',
      'rate_limits',
      'server_keys',
      'sessions',
      'settings',
    ]);
  });

  it('applies the documented indexes', async () => {
    expect(await namesOf('index')).toEqual([
      'idx_admin_audit_created_at',
      'idx_login_pending_expires_at',
      'idx_media_created_at',
      'idx_media_deleted_at',
      'idx_messages_channel_seq',
      'idx_messages_created_at',
      'idx_password_resets_account_id',
      'idx_rate_limits_window_start',
      'idx_server_keys_key_version',
      'idx_sessions_account_id',
    ]);
  });

  it('can be reset and reapplied between tests', async () => {
    await resetDatabase();
    expect(await namesOf('table')).toContain('accounts');
  });
});
