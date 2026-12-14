// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { queryAll, queryOne, requireRow } from './query';
import type {
  AccountRow,
  AccountStatus,
  CreateAccountInput,
  ListAccountsOptions,
  UpdateAccountPasswordInput,
  UpdateAccountTotpInput,
} from './types';

const ACCOUNT_COLUMNS = `
  id,
  username,
  role,
  status,
  salt,
  auth_key_hash AS authKeyHash,
  key_suite AS keySuite,
  public_key AS publicKey,
  enc_private_key AS encPrivateKey,
  totp_secret_enc AS totpSecretEnc,
  totp_enabled AS totpEnabled,
  totp_last_step AS totpLastStep,
  avatar_media_id AS avatarMediaId,
  created_at AS createdAt,
  password_changed_at AS passwordChangedAt
`;

export async function getAccountById(
  db: D1Database,
  id: number,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`,
    [id],
  );
}

export async function getAccountByUsername(
  db: D1Database,
  username: string,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE username = ?`,
    [username],
  );
}

export async function listAccounts(
  db: D1Database,
  options: ListAccountsOptions = {},
): Promise<AccountRow[]> {
  if (options.status !== undefined) {
    if (options.limit !== undefined) {
      return queryAll<AccountRow>(
        db,
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE status = ? ORDER BY id ASC LIMIT ?`,
        [options.status, options.limit],
      );
    }

    return queryAll<AccountRow>(
      db,
      `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE status = ? ORDER BY id ASC`,
      [options.status],
    );
  }

  if (options.limit !== undefined) {
    return queryAll<AccountRow>(
      db,
      `SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY id ASC LIMIT ?`,
      [options.limit],
    );
  }

  return queryAll<AccountRow>(
    db,
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts ORDER BY id ASC`,
  );
}

export async function createAccount(
  db: D1Database,
  input: CreateAccountInput,
): Promise<AccountRow> {
  const row = await queryOne<AccountRow>(
    db,
    `INSERT INTO accounts (
       username, role, status, salt, auth_key_hash, key_suite, public_key,
       enc_private_key, totp_secret_enc, totp_enabled, totp_last_step,
       avatar_media_id, created_at, password_changed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING ${ACCOUNT_COLUMNS}`,
    [
      input.username,
      input.role ?? 'member',
      input.status ?? 'active',
      input.salt,
      input.authKeyHash,
      input.keySuite,
      input.publicKey,
      input.encPrivateKey,
      input.totpSecretEnc,
      input.totpEnabled ?? 0,
      input.totpLastStep ?? null,
      input.avatarMediaId ?? null,
      input.createdAt,
      input.passwordChangedAt ?? null,
    ],
  );

  return requireRow(row, 'createAccount');
}

export async function updateAccountStatus(
  db: D1Database,
  id: number,
  status: AccountStatus,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `UPDATE accounts SET status = ? WHERE id = ? RETURNING ${ACCOUNT_COLUMNS}`,
    [status, id],
  );
}

export async function updateAccountRole(
  db: D1Database,
  id: number,
  role: AccountRow['role'],
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `UPDATE accounts SET role = ? WHERE id = ? RETURNING ${ACCOUNT_COLUMNS}`,
    [role, id],
  );
}

export async function updateAccountPassword(
  db: D1Database,
  id: number,
  input: UpdateAccountPasswordInput,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `UPDATE accounts
     SET salt = ?, auth_key_hash = ?, password_changed_at = ?
     WHERE id = ?
     RETURNING ${ACCOUNT_COLUMNS}`,
    [input.salt, input.authKeyHash, input.passwordChangedAt, id],
  );
}

export async function updateAccountTotp(
  db: D1Database,
  id: number,
  input: UpdateAccountTotpInput,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `UPDATE accounts
     SET totp_secret_enc = ?, totp_enabled = ?, totp_last_step = ?
     WHERE id = ?
     RETURNING ${ACCOUNT_COLUMNS}`,
    [input.totpSecretEnc, input.totpEnabled, input.totpLastStep, id],
  );
}

/**
 * Advance the last accepted TOTP step without rewriting the encrypted secret.
 * The step must be strictly greater than the stored value, so a replayed or
 * concurrent login/step-up code cannot consume the same time step twice. The
 * update is a single conditional statement, not a read-then-write race.
 */
export async function setAccountTotpLastStep(
  db: D1Database,
  id: number,
  step: number,
): Promise<AccountRow | null> {
  return queryOne<AccountRow>(
    db,
    `UPDATE accounts
     SET totp_last_step = ?
     WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)
     RETURNING ${ACCOUNT_COLUMNS}`,
    [step, id, step],
  );
}
