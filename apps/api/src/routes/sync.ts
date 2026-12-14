// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SyncMessage, SyncResponse } from '@bothy/shared';
import { PAGE_SIZE, RATE_LIMITS } from '@bothy/shared/config';
import { z } from 'zod';

import { requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import { bytesToBase64 } from '../crypto';
import {
  getConfigVersion,
  getRotationState,
  getServerKeyVersion,
  hasUngrantedServerKeyVersions,
  listMessagesSince,
} from '../db';
import { jsonResponse, rateLimited } from '../http';
import type { AuthContext } from './auth';

/**
 * `since` is a non-negative global seq cursor; `limit` is 1..PAGE_SIZE. Both
 * arrive as digit strings and unknown keys are rejected before this runs.
 */
export const syncQuery = z.strictObject({
  since: z
    .string()
    .regex(/^\d+$/, { message: 'since must be a non-negative integer' })
    .refine((value) => Number.isSafeInteger(Number(value)), {
      message: 'since must be a safe integer',
    })
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/, { message: 'limit must be a positive integer' })
    .refine((value) => {
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= PAGE_SIZE;
    }, { message: `limit must be between 1 and ${PAGE_SIZE}` })
    .optional(),
});

type SyncQuery = z.infer<typeof syncQuery>;

export async function getSync(
  ctx: AuthContext,
  query: SyncQuery,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const caller = authenticated.value.account;
  const decision = await consumeRateLimit(
    ctx.db,
    RATE_LIMITS.sync,
    accountSubject(caller.id),
    ctx.now,
  );
  if (!decision.allowed) {
    return rateLimited(decision.retryAfterSeconds);
  }

  const since = query.since === undefined ? 0 : Number(query.since);
  const limit = query.limit === undefined ? PAGE_SIZE : Number(query.limit);

  // Ask for one extra row so hasMore is decided without a second count query.
  const rows = await listMessagesSince(ctx.db, since, { limit: limit + 1 });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const [configVersion, keyVersion, rotationState, grantsPending] =
    await Promise.all([
      getConfigVersion(ctx.db),
      getServerKeyVersion(ctx.db),
      getRotationState(ctx.db),
      hasUngrantedServerKeyVersions(ctx.db),
    ]);

  const messages: SyncMessage[] = page.map((row) => ({
    seq: row.seq,
    id: row.id,
    channelId: row.channelId,
    senderId: row.senderId,
    keyVersion: row.keyVersion,
    ciphertext: bytesToBase64(new Uint8Array(row.ciphertext)),
    createdAt: row.createdAt,
  }));

  const body: SyncResponse = {
    messages,
    hasMore,
    configVersion,
    keyVersion,
    rotationState,
    grantsPending,
  };
  return jsonResponse(body);
}
