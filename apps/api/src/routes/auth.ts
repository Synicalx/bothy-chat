// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  KEY_SUITE,
  PENDING_TOKEN_TTL_SECONDS,
  RATE_LIMITS,
} from '@bothy/shared/config';
import type { z } from 'zod';

import {
  bumpConfigVersion,
  consumeLoginPending,
  createAccount,
  createLoginPending,
  createSession,
  deleteSession,
  getAccountById,
  getAccountByUsername,
  getInviteByCodeHash,
  getLoginPending,
  incrementLoginPendingAttempts,
  initializeServerState,
  setAccountTotpLastStep,
} from '../db';
import type { AccountRow } from '../db';
import { queryOne, runStatement } from '../db/query';
import type { AppConfig } from '../config';
import {
  constantTimeEqualString,
  decryptTotpSecret,
  encryptTotpSecret,
  fakeSalt,
  verifyTotpCode,
} from '../crypto';
import {
  clearedSessionCookie,
  internalError,
  jsonError,
  jsonResponse,
  noContentResponse,
  rateLimited,
  sessionCookie,
} from '../http';
import {
  accountSubject,
  consumeRateLimit,
  ipSubject,
  pendingSubject,
  usernameSubject,
} from '../auth/rate-limit';
import { resolveSession, SESSION_MAX_AGE_SECONDS } from '../auth/session';
import { hashAuthKey, hashToken, newToken } from '../auth/tokens';
import type {
  loginPasswordBody,
  loginTotpBody,
  registerBody,
  saltQuery,
  setupAccountBody,
} from '../auth/validation';

export interface AuthContext {
  readonly request: Request;
  readonly config: AppConfig;
  readonly db: D1Database;
  readonly media: R2Bucket;
  readonly now: Date;
  readonly ip: string;
  /** Schedule work that may finish after the response is returned. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

type SetupAccountBody = z.infer<typeof setupAccountBody>;
type RegisterBody = z.infer<typeof registerBody>;
type LoginPasswordBody = z.infer<typeof loginPasswordBody>;
type LoginTotpBody = z.infer<typeof loginTotpBody>;
type SaltQuery = z.infer<typeof saltQuery>;

const DUMMY_AUTH_KEY_HASH = '0'.repeat(64);

function forbidden(): Response {
  return jsonError(403, 'forbidden', 'Forbidden');
}

function unauthorized(): Response {
  return jsonError(401, 'unauthorized', 'Unauthorized');
}

function invalidCredentials(): Response {
  return jsonError(401, 'invalid_credentials', 'Username or password is incorrect');
}

function pendingExpired(): Response {
  return jsonError(401, 'pending_expired', 'Login expired');
}

function inviteInvalid(): Response {
  return jsonError(403, 'invite_invalid', 'Invite is invalid');
}

function nowSeconds(ctx: AuthContext): number {
  return Math.floor(ctx.now.getTime() / 1_000);
}

/** ISO 8601 timestamps may or may not include milliseconds; parse both. */
export function isExpired(timestamp: string, now: Date): boolean {
  const parsed = Date.parse(timestamp);
  return !Number.isFinite(parsed) || parsed <= now.getTime();
}

async function enforce(
  ctx: AuthContext,
  policy: (typeof RATE_LIMITS)[keyof typeof RATE_LIMITS],
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

export function publicAccount(account: AccountRow): {
  id: number;
  username: string;
  role: AccountRow['role'];
  avatarMediaId: string | null;
} {
  return {
    id: account.id,
    username: account.username,
    role: account.role,
    avatarMediaId: account.avatarMediaId,
  };
}

export async function countAccounts(db: D1Database): Promise<number> {
  const row = await queryOne<{ count: number }>(db, 'SELECT COUNT(*) AS count FROM accounts');
  return row?.count ?? 0;
}

/* -------------------------------------------------------------------------- */
/* Setup and salt                                                             */
/* -------------------------------------------------------------------------- */

export async function getSetupStatus(ctx: AuthContext): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.setup, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }
  return jsonResponse({ required: (await countAccounts(ctx.db)) === 0 });
}

export async function getSalt(ctx: AuthContext, query: SaltQuery): Promise<Response> {
  const ipLimited = await enforce(ctx, RATE_LIMITS.saltIp, ipSubject(ctx.ip));
  if (ipLimited !== null) {
    return ipLimited;
  }
  const userLimited = await enforce(
    ctx,
    RATE_LIMITS.saltUsername,
    usernameSubject(query.username),
  );
  if (userLimited !== null) {
    return userLimited;
  }

  const account = await getAccountByUsername(ctx.db, query.username);
  // Disabled accounts use the same fake salt as unknown usernames so the
  // endpoint does not reveal whether an account exists.
  const salt =
    account !== null && account.status === 'active'
      ? account.salt
      : await fakeSalt(ctx.config.totpEncKey, query.username);
  return jsonResponse({ salt });
}

export async function postSetupAccount(
  ctx: AuthContext,
  body: SetupAccountBody,
): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.setup, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  const token = ctx.request.headers.get('X-Setup-Token');
  if (token === null || !constantTimeEqualString(token, ctx.config.setupToken)) {
    return forbidden();
  }

  const step = await verifyTotpCode(body.totpSecret, body.totpCode, nowSeconds(ctx));
  if (step === null) {
    return invalidCredentials();
  }

  const [authKeyHash, totpSecretEnc] = await Promise.all([
    hashAuthKey(body.authKey),
    encryptTotpSecret(ctx.config.totpEncKey, body.totpSecret),
  ]);
  const createdAt = ctx.now.toISOString();

  // The `WHERE NOT EXISTS` makes bootstrap atomic: exactly one account can win
  // even if two setup requests race, and the loser sees setup_closed.
  const row = await queryOne<{ id: number; username: string; role: AccountRow['role'] }>(
    ctx.db,
    `INSERT INTO accounts (
       username, role, status, salt, auth_key_hash, key_suite, public_key,
       enc_private_key, totp_secret_enc, totp_enabled, totp_last_step,
       avatar_media_id, created_at, password_changed_at
     )
     SELECT ?, 'admin', 'active', ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, NULL
     WHERE NOT EXISTS (SELECT 1 FROM accounts)
     RETURNING id, username, role`,
    [
      body.username,
      body.salt,
      authKeyHash,
      KEY_SUITE,
      body.publicKey,
      body.encPrivateKey,
      totpSecretEnc,
      step,
      createdAt,
    ],
  );

  if (row === null) {
    return jsonError(403, 'setup_closed', 'Setup is closed');
  }

  try {
    await initializeServerState(ctx.db, {
      createdAt,
      keyVersion: 0,
      rotationState: 'idle',
      configVersion: 0,
    });
  } catch {
    // Do not leave a bootstrap account that never got a server state row.
    // Deleting it reopens setup; initializeServerState is idempotent on retry.
    await runStatement(ctx.db, 'DELETE FROM accounts WHERE id = ?', [row.id]);
    return internalError();
  }

  return jsonResponse({ id: row.id, username: row.username, role: row.role }, 201);
}

/* -------------------------------------------------------------------------- */
/* Registration                                                               */
/* -------------------------------------------------------------------------- */

function isUniqueUsernameError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed');
}

export async function postRegister(
  ctx: AuthContext,
  body: RegisterBody,
): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.register, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  const nowIso = ctx.now.toISOString();
  const invite = await getInviteByCodeHash(ctx.db, await hashToken(body.inviteCode));
  if (
    invite === null ||
    invite.usedBy !== null ||
    invite.usedAt !== null ||
    invite.revokedAt !== null ||
    isExpired(invite.expiresAt, ctx.now)
  ) {
    return inviteInvalid();
  }

  const step = await verifyTotpCode(body.totpSecret, body.totpCode, nowSeconds(ctx));
  if (step === null) {
    return invalidCredentials();
  }

  const [authKeyHash, totpSecretEnc] = await Promise.all([
    hashAuthKey(body.authKey),
    encryptTotpSecret(ctx.config.totpEncKey, body.totpSecret),
  ]);

  let account: AccountRow;
  try {
    account = await createAccount(ctx.db, {
      username: body.username,
      role: 'member',
      status: 'active',
      salt: body.salt,
      authKeyHash,
      keySuite: KEY_SUITE,
      publicKey: body.publicKey,
      encPrivateKey: body.encPrivateKey,
      totpSecretEnc,
      totpEnabled: 1,
      totpLastStep: step,
      createdAt: nowIso,
    });
  } catch (error) {
    if (isUniqueUsernameError(error)) {
      return jsonError(409, 'conflict', 'Username already exists');
    }
    throw error;
  }

  // Claim the invite only if it is still unused, unrevoked, and unexpired.
  // D1 cannot run an interactive transaction, so a lost claim compensates by
  // deleting the account we just created. No orphan account survives.
  const claimed = await queryOne<{ id: string }>(
    ctx.db,
    `UPDATE invites SET used_by = ?, used_at = ?
     WHERE id = ? AND used_by IS NULL AND used_at IS NULL
       AND revoked_at IS NULL AND expires_at > ?
     RETURNING id`,
    [account.id, nowIso, invite.id, nowIso],
  );

  if (claimed === null) {
    await runStatement(ctx.db, 'DELETE FROM accounts WHERE id = ?', [account.id]);
    return inviteInvalid();
  }

  // A new account changes the member list. Bump the shared marker so every
  // open client refetches members instead of keeping a stale roster.
  await bumpConfigVersion(ctx.db);

  return jsonResponse(
    { id: account.id, username: account.username, role: account.role },
    201,
  );
}

/* -------------------------------------------------------------------------- */
/* Login and sessions                                                         */
/* -------------------------------------------------------------------------- */

export async function postLoginPassword(
  ctx: AuthContext,
  body: LoginPasswordBody,
): Promise<Response> {
  const ipLimited = await enforce(ctx, RATE_LIMITS.loginPasswordIp, ipSubject(ctx.ip));
  if (ipLimited !== null) {
    return ipLimited;
  }
  const userLimited = await enforce(
    ctx,
    RATE_LIMITS.loginPasswordUsername,
    usernameSubject(body.username),
  );
  if (userLimited !== null) {
    return userLimited;
  }

  const account = await getAccountByUsername(ctx.db, body.username);
  const providedHash = await hashAuthKey(body.authKey);
  const storedHash = account?.authKeyHash ?? DUMMY_AUTH_KEY_HASH;

  // Always perform the comparison, even for an unknown username, so the
  // response and timing do not reveal whether the account exists.
  const passwordMatches = constantTimeEqualString(providedHash, storedHash);
  if (
    account === null ||
    !passwordMatches ||
    account.status !== 'active' ||
    account.totpEnabled !== 1
  ) {
    return invalidCredentials();
  }

  const token = newToken();
  const nowIso = ctx.now.toISOString();
  const expiresAt = new Date(
    ctx.now.getTime() + PENDING_TOKEN_TTL_SECONDS * 1_000,
  ).toISOString();

  await createLoginPending(ctx.db, {
    id: await hashToken(token),
    accountId: account.id,
    createdAt: nowIso,
    expiresAt,
  });

  return jsonResponse({ pendingToken: token, totpRequired: true });
}

export async function postLoginTotp(
  ctx: AuthContext,
  body: LoginTotpBody,
): Promise<Response> {
  const tokenHash = await hashToken(body.pendingToken);
  const nowIso = ctx.now.toISOString();
  const pending = await getLoginPending(ctx.db, tokenHash);

  if (
    pending === null ||
    pending.usedAt !== null ||
    isExpired(pending.expiresAt, ctx.now) ||
    pending.totpAttempts >= RATE_LIMITS.loginTotp.limit
  ) {
    return pendingExpired();
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.loginTotp,
    pendingSubject(tokenHash),
  );
  if (limited !== null) {
    return limited;
  }

  const attempts = await incrementLoginPendingAttempts(ctx.db, tokenHash);
  if (attempts === null || attempts > RATE_LIMITS.loginTotp.limit) {
    return pendingExpired();
  }

  const account = await getAccountById(ctx.db, pending.accountId);
  if (account === null || account.status !== 'active' || account.totpEnabled !== 1) {
    return invalidCredentials();
  }

  let secret: string;
  try {
    secret = await decryptTotpSecret(ctx.config.totpEncKey, account.totpSecretEnc);
  } catch {
    // A failed tag or malformed row is a server-side fault, never a user error.
    console.error(JSON.stringify({ event: 'totp_secret_decrypt_failed' }));
    return internalError();
  }

  const step = await verifyTotpCode(secret, body.code, nowSeconds(ctx));
  if (step === null) {
    return invalidCredentials();
  }

  // Single conditional update: only a strictly greater step wins, so a replayed
  // or concurrent code cannot mint a second session.
  const advanced = await setAccountTotpLastStep(ctx.db, account.id, step);
  if (advanced === null) {
    return invalidCredentials();
  }

  const consumed = await consumeLoginPending(ctx.db, tokenHash, nowIso);
  if (consumed === null) {
    return pendingExpired();
  }

  const sessionToken = newToken();
  const sessionId = await hashToken(sessionToken);
  await createSession(ctx.db, {
    id: sessionId,
    accountId: account.id,
    createdAt: nowIso,
    expiresAt: new Date(
      ctx.now.getTime() + SESSION_MAX_AGE_SECONDS * 1_000,
    ).toISOString(),
    lastSeenAt: nowIso,
  });

  const response = jsonResponse({
    account: { id: account.id, username: account.username, role: account.role },
  });
  response.headers.set('Set-Cookie', sessionCookie(sessionToken, SESSION_MAX_AGE_SECONDS));
  return response;
}

export async function postLogout(ctx: AuthContext): Promise<Response> {
  const authenticated = await resolveSession(ctx.db, ctx.request, ctx.now);
  if (authenticated === null) {
    return unauthorized();
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.logout,
    accountSubject(authenticated.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  await deleteSession(ctx.db, authenticated.session.id);
  return noContentResponse({ 'Set-Cookie': clearedSessionCookie() });
}

export async function getSession(ctx: AuthContext): Promise<Response> {
  const authenticated = await resolveSession(ctx.db, ctx.request, ctx.now);
  if (authenticated === null) {
    return unauthorized();
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.session,
    accountSubject(authenticated.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  return jsonResponse({ account: publicAccount(authenticated.account) });
}
