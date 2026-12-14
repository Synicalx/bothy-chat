// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SendMessageResponse } from '@bothy/shared';
import {
  MAX_MESSAGE_CIPHERTEXT_BYTES,
  RATE_LIMITS,
  type RateLimitPolicy,
} from '@bothy/shared/config';
import { z } from 'zod';

import { requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import {
  BLOB_MIN_BYTES,
  BLOB_VERSION,
  base64ToBytes,
} from '../crypto';
import {
  getChannelById,
  getMessageById,
  getRotationState,
  getServerKey,
  getServerKeyVersion,
  insertMessage,
} from '../db';
import type { MessageRow } from '../db';
import { jsonError, jsonResponse, rateLimited } from '../http';
import { sendPushFanOut } from '../push/fanout';
import type { AuthContext } from './auth';

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const safePositive = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);

/**
 * Structure only. The ciphertext is decoded in the handler so an oversized blob
 * can return `payload_too_large` rather than the generic `bad_request` a zod
 * refinement would produce.
 */
export const sendMessageBody = z.strictObject({
  id: z.string().regex(UUID_PATTERN, { message: 'id must be a UUID' }),
  channelId: safePositive,
  keyVersion: safePositive,
  ciphertext: z.string().min(1),
});

type SendMessageBody = z.infer<typeof sendMessageBody>;

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function badRequest(): Response {
  return jsonError(400, 'bad_request', 'Bad request');
}

function notFound(): Response {
  return jsonError(404, 'not_found', 'Not found');
}

function channelArchived(): Response {
  return jsonError(409, 'channel_archived', 'Channel is archived');
}

function keyRotationRequired(): Response {
  return jsonError(
    409,
    'key_rotation_required',
    'The key version is not current. Refetch and retry',
  );
}

function payloadTooLarge(): Response {
  return jsonError(413, 'payload_too_large', 'Payload too large');
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

type CiphertextResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly response: Response };

/**
 * A message ciphertext is a base64 `0x01` symmetric blob: version byte, 24 byte
 * nonce, then ciphertext and tag. Shape only; the server never decrypts it.
 * Length is checked before framing so an oversized blob is always 413.
 */
function decodeCiphertext(value: string): CiphertextResult {
  const bytes = base64ToBytes(value);
  if (bytes === null) {
    return { ok: false, response: badRequest() };
  }
  if (bytes.length > MAX_MESSAGE_CIPHERTEXT_BYTES) {
    return { ok: false, response: payloadTooLarge() };
  }
  if (bytes.length < BLOB_MIN_BYTES || bytes[0] !== BLOB_VERSION) {
    return { ok: false, response: badRequest() };
  }
  return { ok: true, bytes };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function messageResponse(row: MessageRow): Response {
  const body: SendMessageResponse = {
    seq: row.seq,
    createdAt: row.createdAt,
    keyVersion: row.keyVersion,
  };
  return jsonResponse(body);
}

/** `messages.id` is UNIQUE; a concurrent retry of the same id loses the insert. */
function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

async function enforce(
  ctx: AuthContext,
  policy: RateLimitPolicy,
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

/* -------------------------------------------------------------------------- */
/* POST /api/messages                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Store an already-encrypted message envelope.
 *
 * Idempotency comes first: if `id` already exists the stored row is returned as
 * is, before any channel, rotation, version, or seal check and before the
 * ciphertext is re-validated. That makes a client retry safe even after the
 * server key rotated, which is exactly the outbox case the contract describes.
 * The row is also treated as the source of truth for its sender, channel, and
 * key version; a second member reusing an id gets the original row, never a
 * second write.
 */
export async function postMessage(
  ctx: AuthContext,
  body: SendMessageBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const caller = authenticated.value.account;
  const limited = await enforce(
    ctx,
    RATE_LIMITS.messagesSend,
    accountSubject(caller.id),
  );
  if (limited !== null) {
    return limited;
  }

  const existing = await getMessageById(ctx.db, body.id);
  if (existing !== null) {
    return messageResponse(existing);
  }

  const ciphertext = decodeCiphertext(body.ciphertext);
  if (!ciphertext.ok) {
    return ciphertext.response;
  }

  const channel = await getChannelById(ctx.db, body.channelId);
  if (channel === null) {
    return notFound();
  }
  if (channel.archivedAt !== null) {
    return channelArchived();
  }

  const [keyVersion, rotationState] = await Promise.all([
    getServerKeyVersion(ctx.db),
    getRotationState(ctx.db),
  ]);

  // While a removal is outstanding, anything sent now would still be readable
  // by the removed member, so every send waits for the rotation.
  if (rotationState === 'pending') {
    return keyRotationRequired();
  }
  if (body.keyVersion !== keyVersion) {
    return keyRotationRequired();
  }
  if ((await getServerKey(ctx.db, caller.id, body.keyVersion)) === null) {
    return keyRotationRequired();
  }

  let row: MessageRow;
  try {
    row = await insertMessage(ctx.db, {
      id: body.id,
      channelId: body.channelId,
      senderId: caller.id,
      keyVersion: body.keyVersion,
      ciphertext: toArrayBuffer(ciphertext.bytes),
      createdAt: ctx.now.toISOString(),
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const raced = await getMessageById(ctx.db, body.id);
      if (raced !== null) {
        return messageResponse(raced);
      }
    }
    throw error;
  }

  // Only a genuinely new insert notifies other devices. The waitUntil promise
  // never delays or fails this response, and a repeat id returned above never
  // reaches this point.
  ctx.waitUntil(sendPushFanOut(ctx, caller.id));

  return messageResponse(row);
}
