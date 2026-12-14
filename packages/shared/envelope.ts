// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { z } from 'zod';

import { GIF_MEDIA_HOSTS, GIF_PROVIDER, MAX_MESSAGE_CIPHERTEXT_BYTES } from './config';
import { base64ToBytes } from './crypto/encoding';

/**
 * The plaintext message envelope from the Crypto Spec. It is JSON encoded and
 * encrypted before it leaves the client; this module only validates and
 * serializes the plaintext shape. Encryption happens in a later milestone.
 */

export const ENVELOPE_VERSION = 1;

export type EnvelopeKind = 'text' | 'media' | 'gif';

export interface EnvelopeThumb {
  id: string;
  key: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
}

export interface EnvelopeMedia {
  id: string;
  key: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  thumb?: EnvelopeThumb | null;
}

/**
 * A GIF selected from the client-direct provider picker. The media is hotlinked
 * from the provider, not encrypted or stored by Bothy. Only the provider's
 * media hosts are accepted, so a crafted envelope cannot point an `<img>` at an
 * arbitrary origin.
 */
export interface EnvelopeGif {
  provider: typeof GIF_PROVIDER;
  id: string;
  url: string;
  previewUrl: string;
  width: number;
  height: number;
  title?: string;
}

export interface MessageEnvelope {
  v: 1;
  id: string;
  channelId: number;
  senderId: number;
  sentAt: string;
  kind: EnvelopeKind;
  text?: string;
  media?: EnvelopeMedia | null;
  gif?: EnvelopeGif | null;
}

const SAFE_MAX = Number.MAX_SAFE_INTEGER;
const ISO_STRING =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const base64KeySchema = z.string().refine(
  (value) => {
    const bytes = base64ToBytes(value);
    return bytes !== null && bytes.length === 32;
  },
  { message: 'Key must be base64 of exactly 32 bytes' },
);

const mimeSchema = z.string().min(1).max(100);
const uuidSchema = z.uuid();
const positiveIdSchema = z.number().int().positive().max(SAFE_MAX);
const nonNegativeSchema = z.number().int().nonnegative().max(SAFE_MAX);

const thumbSchema = z.strictObject({
  id: uuidSchema,
  key: base64KeySchema,
  mime: mimeSchema,
  bytes: nonNegativeSchema,
  width: nonNegativeSchema,
  height: nonNegativeSchema,
});

const mediaSchema = z.strictObject({
  id: uuidSchema,
  key: base64KeySchema,
  mime: mimeSchema,
  bytes: nonNegativeSchema,
  width: nonNegativeSchema,
  height: nonNegativeSchema,
  thumb: thumbSchema.nullable().optional(),
});

function isProviderMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      GIF_MEDIA_HOSTS.some((host) => host === url.hostname)
    );
  } catch {
    return false;
  }
}

const providerUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine(isProviderMediaUrl, {
    message: 'GIF URLs must use an https KLIPY media host',
  });

const gifSchema = z.strictObject({
  provider: z.literal(GIF_PROVIDER),
  id: z.string().min(1).max(200),
  url: providerUrlSchema,
  previewUrl: providerUrlSchema,
  width: nonNegativeSchema,
  height: nonNegativeSchema,
  title: z.string().max(200).optional(),
});

const envelopeSchema = z
  .strictObject({
    v: z.literal(ENVELOPE_VERSION),
    id: uuidSchema,
    channelId: positiveIdSchema,
    senderId: positiveIdSchema,
    sentAt: z.string().regex(ISO_STRING, 'sentAt must be an ISO 8601 timestamp'),
    kind: z.enum(['text', 'media', 'gif']),
    text: z.string().max(MAX_MESSAGE_CIPHERTEXT_BYTES).optional(),
    media: mediaSchema.nullable().optional(),
    gif: gifSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'text' && value.text === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['text'],
        message: 'Text envelopes require text',
      });
    }
    if (value.kind === 'media' && (value.media === undefined || value.media === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['media'],
        message: 'Media envelopes require media',
      });
    }
    if (value.kind === 'gif' && (value.gif === undefined || value.gif === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['gif'],
        message: 'GIF envelopes require gif',
      });
    }

    // A message carries exactly one payload kind. Null is allowed for the
    // fields a kind does not use, but a populated value is not.
    if (value.kind !== 'media' && value.media !== undefined && value.media !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['media'],
        message: 'Only media envelopes may include media',
      });
    }
    if (value.kind !== 'gif' && value.gif !== undefined && value.gif !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['gif'],
        message: 'Only GIF envelopes may include gif',
      });
    }
  });

export function parseEnvelope(value: unknown): MessageEnvelope {
  return envelopeSchema.parse(value);
}

function serializeMedia(media: EnvelopeMedia): EnvelopeMedia {
  return {
    id: media.id,
    key: media.key,
    mime: media.mime,
    bytes: media.bytes,
    width: media.width,
    height: media.height,
    ...(media.thumb === undefined
      ? {}
      : {
          thumb:
            media.thumb === null
              ? null
              : {
                  id: media.thumb.id,
                  key: media.thumb.key,
                  mime: media.thumb.mime,
                  bytes: media.thumb.bytes,
                  width: media.thumb.width,
                  height: media.thumb.height,
                },
        }),
  };
}

function serializeGif(gif: EnvelopeGif): EnvelopeGif {
  return {
    provider: gif.provider,
    id: gif.id,
    url: gif.url,
    previewUrl: gif.previewUrl,
    width: gif.width,
    height: gif.height,
    ...(gif.title === undefined ? {} : { title: gif.title }),
  };
}

/** Stable key order, so a parsed envelope always serializes byte for byte. */
export function serializeEnvelope(envelope: MessageEnvelope): string {
  const ordered = {
    v: envelope.v,
    id: envelope.id,
    channelId: envelope.channelId,
    senderId: envelope.senderId,
    sentAt: envelope.sentAt,
    kind: envelope.kind,
    ...(envelope.text === undefined ? {} : { text: envelope.text }),
    ...(envelope.media === undefined
      ? {}
      : { media: envelope.media === null ? null : serializeMedia(envelope.media) }),
    ...(envelope.gif === undefined
      ? {}
      : { gif: envelope.gif === null ? null : serializeGif(envelope.gif) }),
  };
  return JSON.stringify(ordered);
}
