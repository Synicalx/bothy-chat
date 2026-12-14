// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { RATE_LIMITS } from '@bothy/shared/config';

import { decryptTotpSecret, verifyTotpCode } from '../crypto';
import { setAccountTotpLastStep } from '../db';
import { internalError, jsonError, rateLimited } from '../http';
import type { AuthContext } from '../routes/auth';
import type { GuardResult } from './guards';
import { accountSubject, consumeRateLimit } from './rate-limit';
import type { AuthenticatedSession } from './session';

function invalidCredentials(): Response {
  return jsonError(401, 'invalid_credentials', 'Username or password is incorrect');
}

/**
 * Verify a fresh `X-TOTP-Code` for a high impact admin action.
 *
 * Missing header -> `totp_required` (403). A wrong, expired, or replayed code
 * -> `invalid_credentials` (401). The accepted time step is written through the
 * same strictly-increasing `accounts.totp_last_step` guard used by login, so a
 * code is consumed at most once across login and every step-up endpoint.
 */
export async function verifyStepUp(
  ctx: AuthContext,
  authenticated: AuthenticatedSession,
): Promise<GuardResult<null>> {
  const decision = await consumeRateLimit(
    ctx.db,
    RATE_LIMITS.stepUpTotp,
    accountSubject(authenticated.account.id),
    ctx.now,
  );
  if (!decision.allowed) {
    return { ok: false, response: rateLimited(decision.retryAfterSeconds) };
  }

  const header = ctx.request.headers.get('X-TOTP-Code');
  const code = header === null ? '' : header.trim();
  if (code.length === 0) {
    return {
      ok: false,
      response: jsonError(403, 'totp_required', 'TOTP code required'),
    };
  }

  const account = authenticated.account;
  if (account.totpEnabled !== 1) {
    return { ok: false, response: invalidCredentials() };
  }

  let secret: string;
  try {
    secret = await decryptTotpSecret(ctx.config.totpEncKey, account.totpSecretEnc);
  } catch {
    // A failed tag or malformed row is a server-side fault, never a user error.
    console.error(JSON.stringify({ event: 'totp_secret_decrypt_failed' }));
    return { ok: false, response: internalError() };
  }

  const step = await verifyTotpCode(
    secret,
    code,
    Math.floor(ctx.now.getTime() / 1_000),
  );
  if (step === null) {
    return { ok: false, response: invalidCredentials() };
  }

  const advanced = await setAccountTotpLastStep(ctx.db, account.id, step);
  if (advanced === null) {
    // Another login or step-up already consumed this step.
    return { ok: false, response: invalidCredentials() };
  }

  return { ok: true, value: null };
}
