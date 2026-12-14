// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryAll, queryOne, runStatement } from './query';
import type {
  InitializeServerStateInput,
  RotationState,
  ServerState,
  SettingRow,
} from './types';

/** Runtime-state keys stored in the settings table. */
export const SETTING_KEYS = {
  serverKeyVersion: 'server.key_version',
  serverRotationState: 'server.rotation_state',
  serverCreatedAt: 'server.created_at',
  serverConfigVersion: 'server.config_version',
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS] | string;

function parseNonNegativeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid stored ${label}`);
  }
  return parsed;
}

function parseRotationState(value: string | null): RotationState {
  if (value === null) {
    return 'idle';
  }
  if (value === 'idle' || value === 'pending' || value === 'granting') {
    return value;
  }
  throw new Error('Invalid stored server rotation state');
}

export async function getSetting(
  db: D1Database,
  key: SettingKey,
): Promise<string | null> {
  const row = await queryOne<SettingRow>(
    db,
    `SELECT key, value FROM settings WHERE key = ?`,
    [key],
  );
  return row?.value ?? null;
}

export async function setSetting(
  db: D1Database,
  key: SettingKey,
  value: string,
): Promise<void> {
  await runStatement(
    db,
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

export async function getRotationState(db: D1Database): Promise<RotationState> {
  return parseRotationState(await getSetting(db, SETTING_KEYS.serverRotationState));
}

export async function setRotationState(
  db: D1Database,
  state: RotationState,
): Promise<void> {
  await setSetting(db, SETTING_KEYS.serverRotationState, state);
}

export async function getServerCreatedAt(
  db: D1Database,
): Promise<string | null> {
  return getSetting(db, SETTING_KEYS.serverCreatedAt);
}

export async function setServerCreatedAt(
  db: D1Database,
  createdAt: string,
): Promise<void> {
  await setSetting(db, SETTING_KEYS.serverCreatedAt, createdAt);
}

export async function getConfigVersion(db: D1Database): Promise<number> {
  const value = await getSetting(db, SETTING_KEYS.serverConfigVersion);
  return value === null ? 0 : parseNonNegativeInteger(value, 'server config version');
}

/**
 * Bump the list-refetch marker atomically and return the new value.
 */
export async function bumpConfigVersion(db: D1Database): Promise<number> {
  const row = await queryOne<{ value: string }>(
    db,
    `INSERT INTO settings (key, value) VALUES (?, '1')
     ON CONFLICT(key) DO UPDATE
       SET value = CAST(CAST(settings.value AS INTEGER) + 1 AS TEXT)
     RETURNING value`,
    [SETTING_KEYS.serverConfigVersion],
  );

  if (row === null) {
    throw new Error('Database operation returned no row: bumpConfigVersion');
  }
  return parseNonNegativeInteger(row.value, 'server config version');
}

export async function getServerState(db: D1Database): Promise<ServerState> {
  const rows = await queryAll<SettingRow>(
    db,
    `SELECT key, value FROM settings
     WHERE key IN (?, ?, ?, ?)`,
    [
      SETTING_KEYS.serverKeyVersion,
      SETTING_KEYS.serverRotationState,
      SETTING_KEYS.serverCreatedAt,
      SETTING_KEYS.serverConfigVersion,
    ],
  );

  const values = new Map(rows.map((row) => [row.key, row.value]));
  const keyVersionValue = values.get(SETTING_KEYS.serverKeyVersion);
  const configVersionValue = values.get(SETTING_KEYS.serverConfigVersion);

  return {
    keyVersion:
      keyVersionValue === undefined
        ? 0
        : parseNonNegativeInteger(keyVersionValue, 'server key version'),
    rotationState: parseRotationState(
      values.get(SETTING_KEYS.serverRotationState) ?? null,
    ),
    createdAt: values.get(SETTING_KEYS.serverCreatedAt) ?? null,
    configVersion:
      configVersionValue === undefined
        ? 0
        : parseNonNegativeInteger(configVersionValue, 'server config version'),
  };
}

/**
 * Bootstrap the runtime rows without overwriting an existing deployment.
 * Used by setup/seed flows; per-instance env values never live here.
 */
export async function initializeServerState(
  db: D1Database,
  input: InitializeServerStateInput,
): Promise<void> {
  const statements = [
    db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(SETTING_KEYS.serverKeyVersion, String(input.keyVersion ?? 0)),
    db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(
        SETTING_KEYS.serverRotationState,
        input.rotationState ?? 'idle',
      ),
    db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(SETTING_KEYS.serverCreatedAt, input.createdAt),
    db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .bind(
        SETTING_KEYS.serverConfigVersion,
        String(input.configVersion ?? 0),
      ),
  ];

  await db.batch(statements);
}
