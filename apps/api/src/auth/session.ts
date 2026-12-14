// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { SESSION_TTL_DAYS } from '@bothy/shared/config';

import type { AccountRow, SessionRow } from '../db';
import {
  deleteSession,
  getAccountById,
  getSession,
  touchSession,
} from '../db';
import { readCookie, SESSION_COOKIE } from '../http';
import { hashToken } from './tokens';

/** `last_seen_at` is written at most once per hour per session. */
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1_000;

export const SESSION_MAX_AGE_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;

export interface AuthenticatedSession {
  readonly session: SessionRow;
  readonly account: AccountRow;
}

/**
 * Resolve the `sid` cookie to an active account. Expired sessions, missing
 * sessions, and disabled accounts all return null so the route can answer a
 * generic `unauthorized`. The account status is always read from D1; a client
 * supplied role is never trusted.
 */
export async function resolveSession(
  db: D1Database,
  request: Request,
  now: Date,
): Promise<AuthenticatedSession | null> {
  const token = readCookie(request.headers.get('Cookie'), SESSION_COOKIE);
  if (token === null || token.length === 0) {
    return null;
  }

  const sessionId = await hashToken(token);
  const session = await getSession(db, sessionId);
  if (session === null) {
    return null;
  }

  const nowIso = now.toISOString();
  const expiresMs = Date.parse(session.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    await deleteSession(db, sessionId);
    return null;
  }

  const account = await getAccountById(db, session.accountId);
  if (account === null || account.status !== 'active') {
    return null;
  }

  const lastSeenMs = Date.parse(session.lastSeenAt);
  if (!Number.isFinite(lastSeenMs) || now.getTime() - lastSeenMs >= SESSION_TOUCH_INTERVAL_MS) {
    await touchSession(db, sessionId, nowIso);
  }

  return { session, account };
}
