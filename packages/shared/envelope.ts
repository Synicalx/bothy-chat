import { z } from 'zod';

import { MAX_MESSAGE_CIPHERTEXT_BYTES } from './config';
import { base64ToBytes } from './crypto/encoding';

/**
 * The plaintext message envelope from the Crypto Spec. It is JSON encoded and
 * encrypted before it leaves the client; this module only validates and
 * serializes the plaintext shape. Encryption happens in a later milestone.
 */

export const ENVELOPE_VERSION = 1;

export type EnvelopeKind = 'text' | 'media';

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

export interface MessageEnvelope {
  v: 1;
  id: string;
  channelId: number;
  senderId: number;
  sentAt: string;
  kind: EnvelopeKind;
  text?: string;
  media?: EnvelopeMedia | null;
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

const envelopeSchema = z
  .strictObject({
    v: z.literal(ENVELOPE_VERSION),
    id: uuidSchema,
    channelId: positiveIdSchema,
    senderId: positiveIdSchema,
    sentAt: z.string().regex(ISO_STRING, 'sentAt must be an ISO 8601 timestamp'),
    kind: z.enum(['text', 'media']),
    text: z.string().max(MAX_MESSAGE_CIPHERTEXT_BYTES).optional(),
    media: mediaSchema.nullable().optional(),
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
  };
  return JSON.stringify(ordered);
}
