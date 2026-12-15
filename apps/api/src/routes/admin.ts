// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  AUDIT_ENTRIES_DEFAULT,
  AUDIT_ENTRIES_MAX,
  AUDIT_SEARCH_MAX_LENGTH,
  INVITE_MAX_HOURS,
  INVITE_MIN_HOURS,
  INVITE_TTL_HOURS,
  RATE_LIMITS,
  RESET_TOKEN_TTL_HOURS,
  type RateLimitPolicy,
} from '@bothy/shared/config';
import { z } from 'zod';

import {
  constantTimeEqualString,
  encryptTotpSecret,
  verifyTotpCode,
} from '../crypto';
import {
  bumpConfigVersion,
  createInvite,
  getAccountById,
  getInviteByCodeHash,
  getInviteById,
  getPasswordReset,
  listInvites,
  markPasswordResetUsed,
  revokeInvite,
  SETTING_KEYS,
  updateAccountRole,
  writeAdminAudit,
} from '../db';
import { queryAll, queryOne } from '../db/query';
import type { AccountRow, AccountStatus } from '../db';
import {
  jsonError,
  jsonResponse,
  noContentResponse,
  rateLimited,
} from '../http';
import { requireAdmin, requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit, ipSubject } from '../auth/rate-limit';
import { verifyStepUp } from '../auth/step-up';
import { hashAuthKey, hashToken, newToken } from '../auth/tokens';
import {
  authKeySchema,
  encPrivateKeySchema,
  inviteCodeSchema,
  publicKeySchema,
  saltSchema,
  totpCodeSchema,
  totpSecretSchema,
} from '../auth/validation';
import type { AuthContext } from './auth';
import { isExpired } from './auth';

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function badRequest(): Response {
  return jsonError(400, 'bad_request', 'Bad request');
}

function unauthorized(): Response {
  return jsonError(401, 'unauthorized', 'Unauthorized');
}

function invalidCredentials(): Response {
  return jsonError(401, 'invalid_credentials', 'Username or password is incorrect');
}

function notEnabled(): Response {
  return jsonError(403, 'not_enabled', 'Feature is not enabled');
}

function inviteInvalid(): Response {
  return jsonError(403, 'invite_invalid', 'Invite is invalid');
}

function resetInvalid(): Response {
  return jsonError(403, 'reset_invalid', 'Reset is invalid');
}

function notFound(): Response {
  return jsonError(404, 'not_found', 'Not found');
}

function lastAdmin(): Response {
  return jsonError(409, 'last_admin', 'Cannot remove or demote the final admin');
}

function inviteConflict(): Response {
  return jsonError(409, 'conflict', 'Invite cannot be revoked');
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const positiveId = z
  .string()
  .regex(/^[1-9]\d*$/, { message: 'id must be a positive integer' })
  .refine((value) => Number.isSafeInteger(Number(value)), {
    message: 'id must be a safe integer',
  });

export const memberIdParams = z.strictObject({ id: positiveId });

export const inviteIdParams = z.strictObject({
  id: z.string().regex(UUID_PATTERN, { message: 'id must be a UUID' }),
});

export const memberRoleBody = z.strictObject({
  role: z.enum(['admin', 'member']),
});

export const createInviteBody = z.strictObject({
  expiresInHours: z
    .number()
    .int()
    .min(INVITE_MIN_HOURS)
    .max(INVITE_MAX_HOURS)
    .optional(),
});

export const inviteValidateBody = z.strictObject({
  code: inviteCodeSchema,
});

const resetTokenSchema = z.string().min(1).max(256);

export const resetValidateBody = z.strictObject({
  token: resetTokenSchema,
});

export const resetSubmitBody = z.strictObject({
  token: resetTokenSchema,
  salt: saltSchema,
  authKey: authKeySchema,
  publicKey: publicKeySchema,
  encPrivateKey: encPrivateKeySchema,
  totpSecret: totpSecretSchema,
  totpCode: totpCodeSchema,
});

export const accountPasswordBody = z.strictObject({
  currentAuthKey: authKeySchema,
  salt: saltSchema,
  authKey: authKeySchema,
  encPrivateKey: encPrivateKeySchema,
});

export const auditQuery = z.strictObject({
  limit: z.string().regex(/^[1-9]\d*$/).optional(),
  q: z.string().trim().min(1).max(AUDIT_SEARCH_MAX_LENGTH).optional(),
});

type MemberIdParams = z.infer<typeof memberIdParams>;
type InviteIdParams = z.infer<typeof inviteIdParams>;
type MemberRoleBody = z.infer<typeof memberRoleBody>;
type CreateInviteBody = z.infer<typeof createInviteBody>;
type InviteValidateBody = z.infer<typeof inviteValidateBody>;
type ResetValidateBody = z.infer<typeof resetValidateBody>;
type ResetSubmitBody = z.infer<typeof resetSubmitBody>;
type AccountPasswordBody = z.infer<typeof accountPasswordBody>;
type AuditQuery = z.infer<typeof auditQuery>;

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

interface MemberListRow {
  readonly id: number;
  readonly username: string;
  readonly role: AccountRow['role'];
  readonly avatarMediaId: string | null;
  readonly status: AccountStatus;
}

interface AuditEntryRow {
  readonly id: number;
  readonly actor: string;
  readonly action: string;
  readonly target: string | null;
  readonly createdAt: string;
}

async function enforce(
  ctx: AuthContext,
  policy: RateLimitPolicy,
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

async function countActiveAdmins(db: D1Database): Promise<number> {
  const row = await queryOne<{ count: number }>(
    db,
    `SELECT COUNT(*) AS count FROM accounts WHERE role = 'admin' AND status = 'active'`,
  );
  return row?.count ?? 0;
}

function nowSeconds(ctx: AuthContext): number {
  return Math.floor(ctx.now.getTime() / 1_000);
}

function isoAfterMs(now: Date, milliseconds: number): string {
  return new Date(now.getTime() + milliseconds).toISOString();
}

/* -------------------------------------------------------------------------- */
/* Members                                                                    */
/* -------------------------------------------------------------------------- */

export async function getMembers(ctx: AuthContext): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.membersList,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const members = await queryAll<MemberListRow>(
    ctx.db,
    `SELECT id, username, role, avatar_media_id AS avatarMediaId, status
     FROM accounts
     ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, username ASC`,
  );

  return jsonResponse({ members });
}

export async function patchMember(
  ctx: AuthContext,
  params: MemberIdParams,
  body: MemberRoleBody,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.membersMutation,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const stepUp = await verifyStepUp(ctx, authenticated.value);
  if (!stepUp.ok) {
    return stepUp.response;
  }

  const target = await getAccountById(ctx.db, Number(params.id));
  if (target === null) {
    return notFound();
  }

  if (
    target.role === 'admin' &&
    target.status === 'active' &&
    body.role === 'member'
  ) {
    if ((await countActiveAdmins(ctx.db)) <= 1) {
      return lastAdmin();
    }
  }

  const updated = await updateAccountRole(ctx.db, target.id, body.role);
  if (updated === null) {
    return notFound();
  }

  if (target.role !== body.role) {
    await bumpConfigVersion(ctx.db);
  }

  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'member.role',
    target: target.username,
    ip: ctx.ip,
    createdAt: ctx.now.toISOString(),
  });

  return noContentResponse();
}

export async function deleteMember(
  ctx: AuthContext,
  params: MemberIdParams,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.membersMutation,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const stepUp = await verifyStepUp(ctx, authenticated.value);
  if (!stepUp.ok) {
    return stepUp.response;
  }

  const target = await getAccountById(ctx.db, Number(params.id));
  if (target === null) {
    return notFound();
  }

  if (target.role === 'admin' && target.status === 'active') {
    if ((await countActiveAdmins(ctx.db)) <= 1) {
      return lastAdmin();
    }
  }

  if (target.id === authenticated.value.account.id) {
    return badRequest();
  }

  if (target.status !== 'active') {
    return notFound();
  }

  // Disable access, drop sessions/push/resets, and force rotation atomically.
  const results = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE accounts SET status = 'disabled'
         WHERE id = ? AND status = 'active'`,
      )
      .bind(target.id),
    ctx.db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(target.id),
    ctx.db
      .prepare('DELETE FROM push_subscriptions WHERE account_id = ?')
      .bind(target.id),
    ctx.db
      .prepare(
        'DELETE FROM password_resets WHERE account_id = ? AND used_at IS NULL',
      )
      .bind(target.id),
    ctx.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, 'pending')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(SETTING_KEYS.serverRotationState),
  ]);
  if (results[0]?.meta.changes !== 1) {
    return notFound();
  }
  await bumpConfigVersion(ctx.db);

  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'member.remove',
    target: target.username,
    ip: ctx.ip,
    createdAt: ctx.now.toISOString(),
  });

  return noContentResponse();
}

export async function postMemberReset(
  ctx: AuthContext,
  params: MemberIdParams,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.membersMutation,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const stepUp = await verifyStepUp(ctx, authenticated.value);
  if (!stepUp.ok) {
    return stepUp.response;
  }

  const target = await getAccountById(ctx.db, Number(params.id));
  if (target === null || target.status !== 'active') {
    return notFound();
  }

  if (target.id === authenticated.value.account.id) {
    return badRequest();
  }

  const token = newToken();
  const tokenHash = await hashToken(token);
  const createdAt = ctx.now.toISOString();
  const expiresAt = isoAfterMs(ctx.now, RESET_TOKEN_TTL_HOURS * 60 * 60 * 1_000);

  // Only one unused reset may exist per account. The delete and insert run in
  // one D1 batch transaction, so concurrent admin resets cannot leave two live
  // tokens. Used rows are kept so the audit trail of previous resets stands.
  await ctx.db.batch([
    ctx.db
      .prepare(
        `DELETE FROM password_resets WHERE account_id = ? AND used_at IS NULL`,
      )
      .bind(target.id),
    ctx.db
      .prepare(
        `INSERT INTO password_resets
           (id, account_id, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(
        tokenHash,
        target.id,
        authenticated.value.account.id,
        createdAt,
        expiresAt,
      ),
  ]);

  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'member.reset',
    target: target.username,
    ip: ctx.ip,
    createdAt,
  });

  // The plaintext token appears once here, in the fragment of the reset URL,
  // and is never stored or logged.
  return jsonResponse(
    { url: `${ctx.config.allowedOrigin}/reset#${token}`, expiresAt },
    201,
  );
}

/* -------------------------------------------------------------------------- */
/* Invites                                                                    */
/* -------------------------------------------------------------------------- */

export async function getInvites(ctx: AuthContext): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.invites,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const invites = await listInvites(ctx.db);

  return jsonResponse({
    invites: invites.map((invite) => ({
      id: invite.id,
      createdAt: invite.createdAt,
      expiresAt: invite.expiresAt,
      usedBy: invite.usedBy,
      revokedAt: invite.revokedAt,
    })),
  });
}

export async function postInvite(
  ctx: AuthContext,
  body: CreateInviteBody,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.invites,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const stepUp = await verifyStepUp(ctx, authenticated.value);
  if (!stepUp.ok) {
    return stepUp.response;
  }

  const hours = body.expiresInHours ?? INVITE_TTL_HOURS;
  const id = crypto.randomUUID();
  const code = newToken();
  const createdAt = ctx.now.toISOString();
  const expiresAt = isoAfterMs(ctx.now, hours * 60 * 60 * 1_000);

  await createInvite(ctx.db, {
    id,
    codeHash: await hashToken(code),
    createdBy: authenticated.value.account.id,
    createdAt,
    expiresAt,
  });

  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'invite.create',
    target: id,
    ip: ctx.ip,
    createdAt,
  });

  // The code is returned once and only its hash is stored.
  return jsonResponse({ id, code, expiresAt }, 201);
}

export async function deleteInvite(
  ctx: AuthContext,
  params: InviteIdParams,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.invites,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const invite = await getInviteById(ctx.db, params.id);
  if (invite === null) {
    return notFound();
  }

  if (
    invite.usedAt !== null ||
    invite.usedBy !== null ||
    invite.revokedAt !== null
  ) {
    return inviteConflict();
  }

  const revoked = await revokeInvite(ctx.db, params.id, ctx.now.toISOString());
  if (revoked === null) {
    return inviteConflict();
  }

  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'invite.revoke',
    target: invite.id,
    ip: ctx.ip,
    createdAt: ctx.now.toISOString(),
  });

  return noContentResponse();
}

export async function postInviteValidate(
  ctx: AuthContext,
  body: InviteValidateBody,
): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.inviteValidate, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  const invite = await getInviteByCodeHash(ctx.db, await hashToken(body.code));
  if (
    invite === null ||
    invite.usedAt !== null ||
    invite.usedBy !== null ||
    invite.revokedAt !== null ||
    isExpired(invite.expiresAt, ctx.now)
  ) {
    return inviteInvalid();
  }

  // Never reveal the issuer or any other invite metadata.
  return jsonResponse({ valid: true, expiresAt: invite.expiresAt });
}

/* -------------------------------------------------------------------------- */
/* Password reset                                                             */
/* -------------------------------------------------------------------------- */

export async function postResetValidate(
  ctx: AuthContext,
  body: ResetValidateBody,
): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.reset, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  const reset = await getPasswordReset(ctx.db, await hashToken(body.token));
  if (
    reset === null ||
    reset.usedAt !== null ||
    isExpired(reset.expiresAt, ctx.now)
  ) {
    return resetInvalid();
  }

  const account = await getAccountById(ctx.db, reset.accountId);
  if (account === null || account.status !== 'active') {
    return resetInvalid();
  }

  return jsonResponse({
    valid: true,
    username: account.username,
    expiresAt: reset.expiresAt,
  });
}

export async function postReset(
  ctx: AuthContext,
  body: ResetSubmitBody,
): Promise<Response> {
  const limited = await enforce(ctx, RATE_LIMITS.reset, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  const tokenHash = await hashToken(body.token);
  const reset = await getPasswordReset(ctx.db, tokenHash);
  if (
    reset === null ||
    reset.usedAt !== null ||
    isExpired(reset.expiresAt, ctx.now)
  ) {
    return resetInvalid();
  }

  const account = await getAccountById(ctx.db, reset.accountId);
  if (account === null || account.status !== 'active') {
    return resetInvalid();
  }

  const step = await verifyTotpCode(body.totpSecret, body.totpCode, nowSeconds(ctx));
  if (step === null) {
    return invalidCredentials();
  }

  const [authKeyHash, totpSecretEnc] = await Promise.all([
    hashAuthKey(body.authKey),
    encryptTotpSecret(ctx.config.totpEncKey, body.totpSecret),
  ]);

  // Claim the single-use token before mutating the account. Two concurrent
  // submissions therefore cannot both complete; the loser sees reset_invalid.
  const claimed = await markPasswordResetUsed(
    ctx.db,
    tokenHash,
    ctx.now.toISOString(),
  );
  if (claimed === null) {
    return resetInvalid();
  }

  // Replace the account bundle and remove every seal/session/push row in one
  // transaction. A reset gets a fresh key bundle and must wait for normal
  // grants. It never touches the server key version or message ciphertext.
  const results = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE accounts
         SET salt = ?, auth_key_hash = ?, public_key = ?, enc_private_key = ?,
             totp_secret_enc = ?, totp_enabled = 1, totp_last_step = ?,
             password_changed_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .bind(
        body.salt,
        authKeyHash,
        body.publicKey,
        body.encPrivateKey,
        totpSecretEnc,
        step,
        ctx.now.toISOString(),
        account.id,
      ),
    ctx.db
      .prepare('DELETE FROM server_keys WHERE account_id = ?')
      .bind(account.id),
    ctx.db
      .prepare('DELETE FROM push_subscriptions WHERE account_id = ?')
      .bind(account.id),
    ctx.db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(account.id),
  ]);
  if (results[0]?.meta.changes !== 1) {
    return resetInvalid();
  }

  return noContentResponse();
}

/* -------------------------------------------------------------------------- */
/* Account                                                                    */
/* -------------------------------------------------------------------------- */

export async function postAccountPassword(
  ctx: AuthContext,
  body: AccountPasswordBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  if (!ctx.config.allowSelfPasswordChange) {
    return notEnabled();
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.accountPassword,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const providedHash = await hashAuthKey(body.currentAuthKey);
  if (
    !constantTimeEqualString(
      providedHash,
      authenticated.value.account.authKeyHash,
    )
  ) {
    return invalidCredentials();
  }

  const authKeyHash = await hashAuthKey(body.authKey);
  // Update the verifier and drop every other device in one transaction. Keep
  // the session that made the change.
  const results = await ctx.db.batch([
    ctx.db
      .prepare(
        `UPDATE accounts
         SET salt = ?, auth_key_hash = ?, enc_private_key = ?, password_changed_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .bind(
        body.salt,
        authKeyHash,
        body.encPrivateKey,
        ctx.now.toISOString(),
        authenticated.value.account.id,
      ),
    ctx.db
      .prepare('DELETE FROM sessions WHERE account_id = ? AND id <> ?')
      .bind(
        authenticated.value.account.id,
        authenticated.value.session.id,
      ),
  ]);
  if (results[0]?.meta.changes !== 1) {
    return unauthorized();
  }

  return noContentResponse();
}

/* -------------------------------------------------------------------------- */
/* Audit                                                                      */
/* -------------------------------------------------------------------------- */

export async function getAudit(
  ctx: AuthContext,
  query: AuditQuery,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.auditRead,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const requested =
    query.limit === undefined ? AUDIT_ENTRIES_DEFAULT : Number(query.limit);
  const limit = Math.min(requested, AUDIT_ENTRIES_MAX);
  const search = query.q;
  const needle = search === undefined ? null : search.toLowerCase();

  // `instr` keeps `%` and `_` literal, and `lower` makes the match
  // case-insensitive over the actor username, raw action, and target. The
  // search never touches the IP column.
  const entries =
    needle === null
      ? await queryAll<AuditEntryRow>(
          ctx.db,
          `SELECT a.id,
                  COALESCE(acc.username, '') AS actor,
                  a.action,
                  a.target,
                  a.created_at AS createdAt
           FROM admin_audit a
           LEFT JOIN accounts acc ON acc.id = a.account_id
           ORDER BY a.id DESC
           LIMIT ?`,
          [limit],
        )
      : await queryAll<AuditEntryRow>(
          ctx.db,
          `SELECT a.id,
                  COALESCE(acc.username, '') AS actor,
                  a.action,
                  a.target,
                  a.created_at AS createdAt
           FROM admin_audit a
           LEFT JOIN accounts acc ON acc.id = a.account_id
           WHERE instr(lower(COALESCE(acc.username, '')), ?) > 0
              OR instr(lower(a.action), ?) > 0
              OR instr(lower(COALESCE(a.target, '')), ?) > 0
           ORDER BY a.id DESC
           LIMIT ?`,
          [needle, needle, needle, limit],
        );

  // Never expose the actor IP, request bodies, tokens, codes, or keys.
  return jsonResponse({ entries });
}
