// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { jsonError } from '../http';
import type { AuthContext } from '../routes/auth';
import { resolveSession, type AuthenticatedSession } from './session';

/**
 * One session guard and one admin guard for every protected route. The role is
 * read from the session account row that `resolveSession` just loaded from D1,
 * never from a header, body, cookie, or cached client value.
 */

export type GuardResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly response: Response };

export function unauthorized(): Response {
  return jsonError(401, 'unauthorized', 'Unauthorized');
}

export function roleRequired(): Response {
  return jsonError(403, 'role_required', 'Admin role required');
}

export async function requireSession(
  ctx: AuthContext,
): Promise<GuardResult<AuthenticatedSession>> {
  const authenticated = await resolveSession(ctx.db, ctx.request, ctx.now);
  if (authenticated === null) {
    return { ok: false, response: unauthorized() };
  }
  return { ok: true, value: authenticated };
}

export async function requireAdmin(
  ctx: AuthContext,
): Promise<GuardResult<AuthenticatedSession>> {
  const result = await requireSession(ctx);
  if (!result.ok) {
    return result;
  }
  if (result.value.account.role !== 'admin') {
    return { ok: false, response: roleRequired() };
  }
  return result;
}
