// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { RateLimitPolicy } from '@bothy/shared/config';

import { blockRateLimit, consumeRateLimit as consumeD1RateLimit, getRateLimit } from '../db';

/**
 * One rate-limit middleware. Policies and limits come from `RATE_LIMITS` in
 * `packages/shared/config.ts`; routes only pass the subject key.
 *
 * `d1` policies use the shared `rate_limits` table. `local` policies use a
 * per-isolate in-memory bucket and write a shared block row only on breach, so
 * normal polling does not spend D1 writes.
 */

interface LocalBucket {
  count: number;
  windowStart: number;
  blockedUntil: number | null;
}

const localBuckets = new Map<string, LocalBucket>();

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export function clientIp(request: Request): string {
  const value = request.headers.get('CF-Connecting-IP');
  return value === null || value.trim() === '' ? 'unknown' : value.trim();
}

export function ipSubject(ip: string): string {
  return `ip:${ip}`;
}

export function usernameSubject(username: string): string {
  return `user:${username.toLowerCase()}`;
}

export function accountSubject(accountId: number): string {
  return `acct:${accountId}`;
}

export function pendingSubject(tokenHash: string): string {
  return `pending:${tokenHash}`;
}

function retryAfter(blockedUntil: string | null, nowMs: number, windowMs: number): number {
  const parsed = blockedUntil === null ? Number.NaN : Date.parse(blockedUntil);
  const remaining = Number.isFinite(parsed) && parsed > nowMs ? parsed - nowMs : windowMs;
  return Math.max(1, Math.ceil(remaining / 1_000));
}

async function consumeLocal(
  db: D1Database,
  policy: RateLimitPolicy,
  key: string,
  now: Date,
): Promise<RateLimitResult> {
  const nowMs = now.getTime();
  const bucketKey = `${policy.scope}\u0000${key}`;
  const existing = localBuckets.get(bucketKey);

  let bucket: LocalBucket;
  if (existing === undefined || nowMs - existing.windowStart >= policy.windowMs) {
    // A block written by another isolate is shared through D1. Check it once
    // per window instead of on every poll, so local limits stay read-cheap.
    let blockedUntil: number | null = null;
    try {
      const shared = await getRateLimit(db, policy.scope, key);
      const sharedBlockedUntil = shared?.blockedUntil ?? null;
      const parsed = sharedBlockedUntil === null ? Number.NaN : Date.parse(sharedBlockedUntil);
      if (Number.isFinite(parsed) && parsed > nowMs) {
        blockedUntil = parsed;
      }
    } catch {
      // Best effort; the local bucket still enforces this isolate's limit.
    }
    bucket = { count: 0, windowStart: nowMs, blockedUntil };
    localBuckets.set(bucketKey, bucket);
  } else {
    bucket = existing;
  }

  if (bucket.blockedUntil !== null && bucket.blockedUntil > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.blockedUntil - nowMs) / 1_000)),
    };
  }

  bucket.count += 1;
  if (bucket.count <= policy.limit) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  bucket.blockedUntil = nowMs + policy.windowMs;
  const blockedUntil = new Date(bucket.blockedUntil).toISOString();

  // Share the breach with other isolates. Best effort: a failed write must not
  // turn a rate-limit rejection into a 500, and it contains no secret.
  try {
    await blockRateLimit(db, {
      scope: policy.scope,
      key,
      blockedUntil,
      now,
    });
  } catch {
    console.error(JSON.stringify({ event: 'rate_limit_block_write_failed' }));
  }

  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil(policy.windowMs / 1_000)),
  };
}

export async function consumeRateLimit(
  db: D1Database,
  policy: RateLimitPolicy,
  key: string,
  now: Date,
): Promise<RateLimitResult> {
  if (policy.backend === 'local') {
    return consumeLocal(db, policy, key, now);
  }

  const decision = await consumeD1RateLimit(db, {
    scope: policy.scope,
    key,
    limit: policy.limit,
    windowMs: policy.windowMs,
    now,
  });

  if (decision.allowed) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  return {
    allowed: false,
    retryAfterSeconds: retryAfter(decision.blockedUntil, now.getTime(), policy.windowMs),
  };
}
