// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MediaUploadResponse } from '@bothy/shared';
import { MEDIA_KINDS } from '@bothy/shared';
import {
  MAX_UPLOAD_BYTES,
  MEDIA_FRAMING_BYTES,
  RATE_LIMITS,
  type RateLimitPolicy,
} from '@bothy/shared/config';
import { z } from 'zod';

import { requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import { BLOB_MIN_BYTES, BLOB_VERSION } from '../crypto';
import { getMedia, insertMedia, mediaObjectKey } from '../db';
import {
  applyBaseSecurityHeaders,
  jsonError,
  jsonResponse,
  rateLimited,
} from '../http';
import type { AuthContext } from './auth';

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const mediaUploadQuery = z.strictObject({
  kind: z.enum(MEDIA_KINDS),
});

export const mediaIdParams = z.strictObject({
  id: z.string().regex(UUID_PATTERN, { message: 'id must be a UUID' }),
});

type MediaUploadQuery = z.infer<typeof mediaUploadQuery>;
type MediaIdParams = z.infer<typeof mediaIdParams>;

/** The largest body accepted by POST /api/media, framing included. */
export const MEDIA_MAX_BODY_BYTES = MAX_UPLOAD_BYTES + MEDIA_FRAMING_BYTES;

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function badRequest(): Response {
  return jsonError(400, 'bad_request', 'Bad request');
}

function notFound(): Response {
  return jsonError(404, 'not_found', 'Not found');
}

function payloadTooLarge(): Response {
  return jsonError(413, 'payload_too_large', 'Payload too large');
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

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

/* -------------------------------------------------------------------------- */
/* POST /api/media                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Store an already-encrypted `0x01` blob. The Worker checks only the framing:
 * it never decrypts, parses, or infers a MIME type. The raw ciphertext length
 * is recorded in D1 and the bytes are kept in R2 under `media/{id}`.
 */
export async function postMedia(
  ctx: AuthContext,
  query: MediaUploadQuery,
  body: Uint8Array,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.mediaUpload,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  if (body.byteLength === 0) {
    return badRequest();
  }
  if (body.byteLength > MEDIA_MAX_BODY_BYTES) {
    return payloadTooLarge();
  }
  if (body.byteLength < BLOB_MIN_BYTES || body[0] !== BLOB_VERSION) {
    return badRequest();
  }

  const id = crypto.randomUUID();
  const key = mediaObjectKey(id);

  await ctx.media.put(key, toArrayBuffer(body), {
    httpMetadata: { contentType: 'application/octet-stream' },
  });

  try {
    await insertMedia(ctx.db, {
      id,
      accountId: authenticated.value.account.id,
      kind: query.kind,
      bytes: body.byteLength,
      createdAt: ctx.now.toISOString(),
    });
  } catch (error) {
    // The D1 row is the source of truth. If it cannot be written, drop the
    // orphaned object rather than leaving bytes no row can ever reference.
    try {
      await ctx.media.delete(key);
    } catch {
      // Best effort; the original failure is the one that matters.
    }
    throw error;
  }

  const response: MediaUploadResponse = { id, bytes: body.byteLength };
  return jsonResponse(response, 201);
}

/* -------------------------------------------------------------------------- */
/* GET /api/media/:id                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Return the stored ciphertext unchanged. The object is immutable by id, so it
 * may be cached privately for a year. Range requests are not supported; the
 * whole body is returned.
 */
export async function getMediaObject(
  ctx: AuthContext,
  params: MediaIdParams,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.mediaDownload,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const row = await getMedia(ctx.db, params.id);
  if (row === null || row.deletedAt !== null) {
    return notFound();
  }

  const object = await ctx.media.get(mediaObjectKey(row.id));
  if (object === null) {
    return notFound();
  }

  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  applyBaseSecurityHeaders(headers);

  return new Response(await object.arrayBuffer(), {
    status: 200,
    headers,
  });
}
