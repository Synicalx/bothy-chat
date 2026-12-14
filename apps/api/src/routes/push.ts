// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_SUBSCRIPTIONS_MAX,
  RATE_LIMITS,
} from '@bothy/shared/config';
import { z } from 'zod';

import { requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import { base64UrlToBytes } from '../crypto';
import {
  deletePushSubscriptionForAccountByEndpoint,
  getPushSubscriptionByEndpoint,
  insertPushSubscriptionWithinLimit,
  updatePushSubscriptionKeys,
} from '../db';
import { jsonError, jsonResponse, noContentResponse, rateLimited } from '../http';
import type { AuthContext } from './auth';

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const IPV4_LITERAL = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const BASE64URL_VALUE = /^[A-Za-z0-9_-]+={0,2}$/;

function isLocalHostname(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'local' ||
    host.endsWith('.local') ||
    host === 'internal' ||
    host.endsWith('.internal') ||
    host === 'home.arpa' ||
    host.endsWith('.home.arpa')
  );
}

/**
 * A push endpoint must be an absolute https URL for a public DNS host. Credentials
 * are rejected, as are IP literals (which covers 0.0.0.0, loopback, link-local,
 * and private IPv4 ranges), localhost, and the local-only DNS suffixes.
 *
 * This prevents using the Worker as a blind POST to a private address while
 * still allowing the real push services (FCM, Mozilla, Apple, and so on).
 */
export function isAllowedPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== 'https:') {
    return false;
  }
  if (url.username !== '' || url.password !== '') {
    return false;
  }

  // URL.hostname lowercases DNS names and includes brackets for IPv6 literals.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host.length === 0) {
    return false;
  }
  if (host.startsWith('[') || host.includes(':')) {
    return false;
  }
  if (IPV4_LITERAL.test(host)) {
    return false;
  }
  return !isLocalHostname(host);
}

const pushEndpoint = z
  .string()
  .trim()
  .min(1)
  .max(PUSH_ENDPOINT_MAX_LENGTH)
  .refine(isAllowedPushEndpoint, { message: 'endpoint must be a public https URL' });

/**
 * Browsers produce these as unpadded base64url values. The bounds reject empty
 * and pathologically large values, and the decode check rejects strings that
 * are not a base64url encoding at all. The Web Push key schedule itself is
 * validated by the provider when the subscription is used.
 */
function isBase64UrlValue(value: string): boolean {
  if (!BASE64URL_VALUE.test(value)) {
    return false;
  }
  const unpadded = value.replace(/=+$/, '');
  return unpadded.length > 0 && base64UrlToBytes(unpadded) !== null;
}

const pushKey = z
  .string()
  .min(1)
  .max(PUSH_ENDPOINT_MAX_LENGTH)
  .refine(isBase64UrlValue, { message: 'key must be base64url' });

const pushKeys = z.strictObject({
  p256dh: pushKey,
  auth: pushKey,
});

export const pushSubscribeBody = z.strictObject({
  endpoint: pushEndpoint,
  keys: pushKeys,
});

export const pushUnsubscribeBody = z.strictObject({
  endpoint: z.string().trim().min(1).max(PUSH_ENDPOINT_MAX_LENGTH),
});

type PushSubscribeBody = z.infer<typeof pushSubscribeBody>;
type PushUnsubscribeBody = z.infer<typeof pushUnsubscribeBody>;

/* -------------------------------------------------------------------------- */
/* Errors and rate limits                                                     */
/* -------------------------------------------------------------------------- */

function conflict(): Response {
  return jsonError(409, 'conflict', 'Conflict');
}

async function enforce(ctx: AuthContext, subject: string): Promise<Response | null> {
  const decision = await consumeRateLimit(
    ctx.db,
    RATE_LIMITS.pushSubscribe,
    subject,
    ctx.now,
  );
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

/* -------------------------------------------------------------------------- */
/* POST /api/push/subscribe                                                   */
/* -------------------------------------------------------------------------- */

export async function postPushSubscribe(
  ctx: AuthContext,
  body: PushSubscribeBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const account = authenticated.value.account;
  const limited = await enforce(ctx, accountSubject(account.id));
  if (limited !== null) {
    return limited;
  }

  // Endpoints are globally unique. The same account may refresh its keys, but
  // another account may never take over an existing endpoint.
  const existing = await getPushSubscriptionByEndpoint(ctx.db, body.endpoint);
  if (existing !== null) {
    if (existing.accountId !== account.id) {
      return conflict();
    }
    const updated = await updatePushSubscriptionKeys(
      ctx.db,
      existing.id,
      body.keys.p256dh,
      body.keys.auth,
    );
    if (updated !== null) {
      return jsonResponse({}, 201);
    }
  }

  try {
    const inserted = await insertPushSubscriptionWithinLimit(
      ctx.db,
      {
        id: crypto.randomUUID(),
        accountId: account.id,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        createdAt: ctx.now.toISOString(),
      },
      PUSH_SUBSCRIPTIONS_MAX,
    );
    if (inserted !== null) {
      return jsonResponse({}, 201);
    }
  } catch (error) {
    if (!isUniqueConstraintError(error)) {
      throw error;
    }

    // Another account claimed the endpoint between the lookup and insert.
    const raced = await getPushSubscriptionByEndpoint(ctx.db, body.endpoint);
    if (raced === null || raced.accountId !== account.id) {
      return conflict();
    }
    const updated = await updatePushSubscriptionKeys(
      ctx.db,
      raced.id,
      body.keys.p256dh,
      body.keys.auth,
    );
    if (updated !== null) {
      return jsonResponse({}, 201);
    }
  }

  return conflict();
}

/* -------------------------------------------------------------------------- */
/* DELETE /api/push/subscribe                                                 */
/* -------------------------------------------------------------------------- */

export async function deletePushSubscribe(
  ctx: AuthContext,
  body: PushUnsubscribeBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const account = authenticated.value.account;
  const limited = await enforce(ctx, accountSubject(account.id));
  if (limited !== null) {
    return limited;
  }

  await deletePushSubscriptionForAccountByEndpoint(ctx.db, account.id, body.endpoint);
  return noContentResponse();
}
