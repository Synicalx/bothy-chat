// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { env } from 'cloudflare:test';

import {
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  encryptTotpSecret,
  generateTotpCode,
  randomBytes,
  sha256Hex,
} from '../../src/crypto';
import { createAccount, type AccountRow, type CreateAccountInput } from '../../src/db';
import { TEST_TOTP_ENC_KEY } from '../helpers';

export const TEST_DB: D1Database = env.DB;

/** 20 byte base32 secret. Test data only. */
export const TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

export async function currentCode(
  secret: string = TEST_TOTP_SECRET,
  timeSeconds: number = nowSeconds(),
): Promise<string> {
  return generateTotpCode(secret, timeSeconds);
}

export function makeAuthKey(): string {
  return bytesToBase64(randomBytes(32));
}

export function makeSalt(): string {
  return bytesToBase64(randomBytes(16));
}

export function makePublicKey(): string {
  return bytesToBase64(randomBytes(32 + 1184));
}

export function makeEncPrivateKey(): string {
  const bytes = randomBytes(1 + 24 + 2432 + 16);
  bytes[0] = 0x01;
  return bytesToBase64(bytes);
}

export interface AccountPayload {
  readonly username: string;
  readonly salt: string;
  readonly authKey: string;
  readonly publicKey: string;
  readonly encPrivateKey: string;
  readonly totpSecret: string;
  readonly totpCode: string;
}

export async function makeAccountPayload(
  username: string,
  secret: string = TEST_TOTP_SECRET,
): Promise<AccountPayload> {
  return {
    username,
    salt: makeSalt(),
    authKey: makeAuthKey(),
    publicKey: makePublicKey(),
    encPrivateKey: makeEncPrivateKey(),
    totpSecret: secret,
    totpCode: await currentCode(secret),
  };
}

export interface SeedAccountOptions {
  readonly username?: string;
  readonly role?: 'admin' | 'member';
  readonly status?: 'active' | 'disabled';
  readonly authKey?: string;
  readonly secret?: string;
  readonly totpEnabled?: number;
  readonly totpLastStep?: number | null;
}

export interface SeededAccount {
  readonly account: AccountRow;
  readonly authKey: string;
  readonly secret: string;
}

export async function seedAccount(
  options: SeedAccountOptions = {},
): Promise<SeededAccount> {
  const authKey = options.authKey ?? makeAuthKey();
  const secret = options.secret ?? TEST_TOTP_SECRET;
  const input: CreateAccountInput = {
    username: options.username ?? `user${Math.floor(Math.random() * 1_000_000)}`,
    role: options.role ?? 'member',
    status: options.status ?? 'active',
    salt: makeSalt(),
    authKeyHash: await sha256Hex(base64ToBytes(authKey) ?? new Uint8Array()),
    keySuite: 'xwing-v1',
    publicKey: makePublicKey(),
    encPrivateKey: makeEncPrivateKey(),
    totpSecretEnc: await encryptTotpSecret(TEST_TOTP_ENC_KEY, secret),
    totpEnabled: options.totpEnabled ?? 1,
    totpLastStep: options.totpLastStep ?? null,
    createdAt: new Date().toISOString(),
  };

  return { account: await createAccount(TEST_DB, input), authKey, secret };
}

export interface CreateInviteOptions {
  readonly code?: string;
  readonly createdBy?: number;
  readonly expiresAt?: string;
  readonly usedBy?: number | null;
  readonly usedAt?: string | null;
  readonly revokedAt?: string | null;
}

export interface CreatedInvite {
  readonly id: string;
  readonly code: string;
}

export async function createInvite(
  options: CreateInviteOptions = {},
): Promise<CreatedInvite> {
  const id = crypto.randomUUID();
  const code = options.code ?? bytesToBase64Url(randomBytes(32));
  const now = new Date();
  const expiresAt =
    options.expiresAt ?? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1_000).toISOString();

  await TEST_DB.prepare(
    `INSERT INTO invites (id, code_hash, created_by, created_at, expires_at, used_by, used_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      await sha256Hex(code),
      options.createdBy ?? 1,
      now.toISOString(),
      expiresAt,
      options.usedBy ?? null,
      options.usedAt ?? null,
      options.revokedAt ?? null,
    )
    .run();

  return { id, code };
}

export function extractSid(response: Response): string {
  const header = response.headers.get('Set-Cookie');
  if (header === null) {
    throw new Error('Expected a Set-Cookie header');
  }
  const match = /(?:^|;\s*)sid=([^;]+)/.exec(header);
  if (match === null || match[1] === undefined) {
    throw new Error('Expected a sid cookie');
  }
  return match[1];
}
