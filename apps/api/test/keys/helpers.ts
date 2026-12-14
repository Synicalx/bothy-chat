// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { env } from 'cloudflare:test';

import { hashToken, newToken } from '../../src/auth/tokens';
import { bytesToBase64 } from '../../src/crypto';
import {
  createSession,
  insertServerKey,
  setRotationState,
  setServerKeyVersion,
} from '../../src/db';
import type { AccountRow, RotationState } from '../../src/db';

export const TEST_DB: D1Database = env.DB;

/** A `0x02` hybrid seal is 1,194 bytes: version, suite, ciphertext, nonce, tag. */
export const SEAL_BYTES = 1_194;

export interface SealOptions {
  readonly length?: number;
  readonly versionByte?: number;
  readonly suiteByte?: number;
}

/**
 * Build a shape-valid seal blob for validation tests. The bytes are not real
 * ciphertext; only the framing matters to the API.
 */
export function makeSeal(options: SealOptions = {}): string {
  const length = options.length ?? SEAL_BYTES;
  const bytes = new Uint8Array(length);
  if (length > 0) {
    crypto.getRandomValues(bytes);
    bytes[0] = options.versionByte ?? 0x02;
  }
  if (length > 1) {
    bytes[1] = options.suiteByte ?? 0x01;
  }
  return bytesToBase64(bytes);
}

export interface KeySession {
  readonly sid: string;
  readonly cookie: string;
}

export async function createSessionFor(
  account: AccountRow,
): Promise<KeySession> {
  const sid = newToken();
  const now = new Date();
  await createSession(TEST_DB, {
    id: await hashToken(sid),
    accountId: account.id,
    createdAt: now.toISOString(),
    expiresAt: new Date(
      now.getTime() + 30 * 24 * 60 * 60 * 1_000,
    ).toISOString(),
    lastSeenAt: now.toISOString(),
  });
  return { sid, cookie: `sid=${sid}` };
}

export async function insertSealFor(
  accountId: number,
  keyVersion = 1,
  sealedKey = makeSeal(),
): Promise<string> {
  await insertServerKey(TEST_DB, {
    accountId,
    keyVersion,
    sealedKey,
    createdAt: new Date().toISOString(),
  });
  return sealedKey;
}

export async function setServerState(
  keyVersion: number,
  rotationState: RotationState,
): Promise<void> {
  await setServerKeyVersion(TEST_DB, keyVersion);
  await setRotationState(TEST_DB, rotationState);
}

export interface StoredServerState {
  readonly keyVersion: number;
  readonly rotationState: string;
}

export async function readServerState(): Promise<StoredServerState> {
  const result = await TEST_DB.prepare(
    `SELECT key, value FROM settings
     WHERE key IN ('server.key_version', 'server.rotation_state')`,
  ).all<{ key: string; value: string }>();

  const values = new Map(result.results.map((row) => [row.key, row.value]));
  return {
    keyVersion: Number(values.get('server.key_version') ?? '0'),
    rotationState: values.get('server.rotation_state') ?? 'idle',
  };
}

export async function countSeals(keyVersion: number): Promise<number> {
  const row = await TEST_DB.prepare(
    'SELECT COUNT(*) AS count FROM server_keys WHERE key_version = ?',
  )
    .bind(keyVersion)
    .first<{ count: number }>();
  return row?.count ?? 0;
}
