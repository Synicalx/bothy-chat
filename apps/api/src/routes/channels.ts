// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  ChannelSummary,
  ChannelsResponse,
  CreateChannelResponse,
} from '@bothy/shared';
import {
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_NAME_MIN_LENGTH,
  CHANNEL_TOPIC_MAX_LENGTH,
  RATE_LIMITS,
  type RateLimitPolicy,
} from '@bothy/shared/config';
import { z } from 'zod';

import { requireAdmin, requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import {
  bumpConfigVersion,
  createChannel,
  getChannelById,
  getChannelByName,
  getNextChannelPosition,
  listChannels,
  updateChannel,
  writeAdminAudit,
} from '../db';
import type { ChannelRow } from '../db';
import {
  jsonError,
  jsonResponse,
  noContentResponse,
  rateLimited,
} from '../http';
import type { AuthContext } from './auth';

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const positiveId = z
  .string()
  .regex(/^[1-9]\d*$/, { message: 'id must be a positive integer' })
  .refine((value) => Number.isSafeInteger(Number(value)), {
    message: 'id must be a safe integer',
  });

export const channelIdParams = z.strictObject({ id: positiveId });

const channelName = z
  .string()
  .trim()
  .transform((value) => value.toLowerCase())
  .pipe(
    z
      .string()
      .min(CHANNEL_NAME_MIN_LENGTH)
      .max(CHANNEL_NAME_MAX_LENGTH)
      .regex(/^[a-z0-9-]+$/, {
        message: 'name must contain only lowercase letters, digits, and hyphens',
      }),
  );

/** A trimmed topic, with an empty string normalised to null (cleared). */
const channelTopic = z
  .string()
  .trim()
  .max(CHANNEL_TOPIC_MAX_LENGTH)
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

const channelPosition = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

export const createChannelBody = z.strictObject({
  name: channelName,
  topic: channelTopic.optional(),
});

export const patchChannelBody = z
  .strictObject({
    name: channelName.optional(),
    topic: channelTopic.optional(),
    position: channelPosition.optional(),
    archived: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'at least one field is required',
  });

type ChannelIdParams = z.infer<typeof channelIdParams>;
type CreateChannelBody = z.infer<typeof createChannelBody>;
type PatchChannelBody = z.infer<typeof patchChannelBody>;

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function notFound(): Response {
  return jsonError(404, 'not_found', 'Not found');
}

function conflict(): Response {
  return jsonError(409, 'conflict', 'Conflict');
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

async function enforce(
  ctx: AuthContext,
  policy: RateLimitPolicy,
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

/** The channels.name UNIQUE constraint is the last line of defence on a race. */
function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

function toSummary(channel: ChannelRow): ChannelSummary {
  return {
    id: channel.id,
    name: channel.name,
    topic: channel.topic,
    position: channel.position,
    archivedAt: channel.archivedAt,
  };
}

/* -------------------------------------------------------------------------- */
/* GET /api/channels                                                          */
/* -------------------------------------------------------------------------- */

export async function getChannels(ctx: AuthContext): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.channelsList,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  // Archived channels stay readable and sort after active ones.
  const rows = await listChannels(ctx.db, { includeArchived: true });
  const body: ChannelsResponse = { channels: rows.map(toSummary) };
  return jsonResponse(body);
}

/* -------------------------------------------------------------------------- */
/* POST /api/channels                                                         */
/* -------------------------------------------------------------------------- */

export async function postChannel(
  ctx: AuthContext,
  body: CreateChannelBody,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.channelsMutation,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  if ((await getChannelByName(ctx.db, body.name)) !== null) {
    return conflict();
  }

  const now = ctx.now.toISOString();
  const position = await getNextChannelPosition(ctx.db);

  let channel: ChannelRow;
  try {
    channel = await createChannel(ctx.db, {
      name: body.name,
      topic: body.topic ?? null,
      position,
      createdBy: authenticated.value.account.id,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return conflict();
    }
    throw error;
  }

  await bumpConfigVersion(ctx.db);
  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'channel.create',
    target: String(channel.id),
    ip: ctx.ip,
    createdAt: now,
  });

  const response: CreateChannelResponse = {
    id: channel.id,
    name: channel.name,
  };
  return jsonResponse(response, 201);
}

/* -------------------------------------------------------------------------- */
/* PATCH /api/channels/:id                                                    */
/* -------------------------------------------------------------------------- */

export async function patchChannel(
  ctx: AuthContext,
  params: ChannelIdParams,
  body: PatchChannelBody,
): Promise<Response> {
  const authenticated = await requireAdmin(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.channelsMutation,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const channel = await getChannelById(ctx.db, Number(params.id));
  if (channel === null) {
    return notFound();
  }

  if (body.name !== undefined && body.name !== channel.name) {
    const existing = await getChannelByName(ctx.db, body.name);
    if (existing !== null && existing.id !== channel.id) {
      return conflict();
    }
  }

  // Archiving sets the timestamp only the first time; unarchiving clears it.
  let archivedAt: string | null | undefined;
  if (body.archived !== undefined) {
    archivedAt = body.archived
      ? (channel.archivedAt ?? ctx.now.toISOString())
      : null;
  }

  const now = ctx.now.toISOString();
  let updated: ChannelRow | null;
  try {
    updated = await updateChannel(ctx.db, channel.id, {
      name: body.name,
      topic: body.topic,
      position: body.position,
      archivedAt,
      updatedAt: now,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return conflict();
    }
    throw error;
  }
  if (updated === null) {
    return notFound();
  }

  await bumpConfigVersion(ctx.db);
  await writeAdminAudit(ctx.db, {
    accountId: authenticated.value.account.id,
    action: 'channel.patch',
    target: String(updated.id),
    ip: ctx.ip,
    createdAt: now,
  });

  return noContentResponse();
}
