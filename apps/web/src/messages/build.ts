// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';
import { bytesToBase64, encryptBlob, utf8 } from '@bothy/shared/crypto';
import {
  ENVELOPE_VERSION,
  parseEnvelope,
  serializeEnvelope,
  type EnvelopeGif,
  type EnvelopeMedia,
  type MessageEnvelope,
} from '@bothy/shared/envelope';

/**
 * Builds the plaintext text envelope from the Crypto Spec and encrypts it with
 * a server key. Text only: media envelopes are the media milestone.
 *
 * The plaintext is preserved exactly. Nothing is trimmed, folded, or escaped.
 * Encryption goes through the shared `0x01` blob module; this file never
 * touches a primitive directly.
 */

export type MessageBuildErrorCode =
  | 'empty_text'
  | 'text_too_long'
  | 'invalid_input'
  | 'invalid_envelope';

const ERROR_MESSAGES: Record<MessageBuildErrorCode, string> = {
  empty_text: 'Message text is empty',
  text_too_long: 'Message text is too long',
  invalid_input: 'Invalid envelope input',
  invalid_envelope: 'Invalid message envelope',
};

export class MessageBuildError extends Error {
  readonly code: MessageBuildErrorCode;

  constructor(code: MessageBuildErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'MessageBuildError';
    this.code = code;
  }
}

export interface BuildTextEnvelopeInput {
  readonly channelId: number;
  readonly senderId: number;
  readonly text: string;
  /** Defaults to `crypto.randomUUID()`. */
  readonly id?: string;
  /** Defaults to the current clock, ISO 8601. */
  readonly sentAt?: string;
}

function requireSafePositive(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new MessageBuildError('invalid_input');
  }
}

export function buildTextEnvelope(input: BuildTextEnvelopeInput): MessageEnvelope {
  requireSafePositive(input.channelId);
  requireSafePositive(input.senderId);

  // The shared constant is a loose upper bound for the plaintext: the encrypted
  // blob is larger, and the send endpoint enforces the exact ciphertext cap.
  if (input.text.length === 0) {
    throw new MessageBuildError('empty_text');
  }
  if (input.text.length > MAX_MESSAGE_CIPHERTEXT_BYTES) {
    throw new MessageBuildError('text_too_long');
  }

  const envelope: MessageEnvelope = {
    v: ENVELOPE_VERSION,
    id: input.id ?? crypto.randomUUID(),
    channelId: input.channelId,
    senderId: input.senderId,
    sentAt: input.sentAt ?? new Date().toISOString(),
    kind: 'text',
    text: input.text,
    media: null,
  };

  try {
    // Validate the shape before it can reach the outbox or the network.
    return parseEnvelope(envelope);
  } catch {
    throw new MessageBuildError('invalid_envelope');
  }
}

export interface BuildMediaEnvelopeInput {
  readonly channelId: number;
  readonly senderId: number;
  readonly media: EnvelopeMedia;
  /** Optional caption. Omitted from the envelope when empty. */
  readonly text?: string;
  /** Defaults to `crypto.randomUUID()`. */
  readonly id?: string;
  /** Defaults to the current clock, ISO 8601. */
  readonly sentAt?: string;
}

/**
 * Builds a media envelope. The per-file keys are already inside `media`; this
 * only assembles and validates the plaintext shape. Encryption happens at send
 * time with the current server key version, exactly like a text message.
 */
export function buildMediaEnvelope(input: BuildMediaEnvelopeInput): MessageEnvelope {
  requireSafePositive(input.channelId);
  requireSafePositive(input.senderId);

  const text = input.text === undefined || input.text.length === 0 ? undefined : input.text;
  if (text !== undefined && text.length > MAX_MESSAGE_CIPHERTEXT_BYTES) {
    throw new MessageBuildError('text_too_long');
  }

  const envelope: MessageEnvelope = {
    v: ENVELOPE_VERSION,
    id: input.id ?? crypto.randomUUID(),
    channelId: input.channelId,
    senderId: input.senderId,
    sentAt: input.sentAt ?? new Date().toISOString(),
    kind: 'media',
    ...(text === undefined ? {} : { text }),
    media: input.media,
  };

  try {
    return parseEnvelope(envelope);
  } catch {
    throw new MessageBuildError('invalid_envelope');
  }
}

export interface BuildGifEnvelopeInput {
  readonly channelId: number;
  readonly senderId: number;
  readonly gif: EnvelopeGif;
  /** Optional caption. Omitted from the envelope when empty. */
  readonly text?: string;
  /** Defaults to `crypto.randomUUID()`. */
  readonly id?: string;
  /** Defaults to the current clock, ISO 8601. */
  readonly sentAt?: string;
}

/**
 * Builds a GIF envelope. The GIF is hotlinked from the provider, so the payload
 * is metadata only; no bytes are encrypted or uploaded. The envelope still goes
 * through the normal server-key encryption, so the URL is visible only to
 * members who can decrypt the message.
 */
export function buildGifEnvelope(input: BuildGifEnvelopeInput): MessageEnvelope {
  requireSafePositive(input.channelId);
  requireSafePositive(input.senderId);

  const text = input.text === undefined || input.text.length === 0 ? undefined : input.text;
  if (text !== undefined && text.length > MAX_MESSAGE_CIPHERTEXT_BYTES) {
    throw new MessageBuildError('text_too_long');
  }

  const envelope: MessageEnvelope = {
    v: ENVELOPE_VERSION,
    id: input.id ?? crypto.randomUUID(),
    channelId: input.channelId,
    senderId: input.senderId,
    sentAt: input.sentAt ?? new Date().toISOString(),
    kind: 'gif',
    ...(text === undefined ? {} : { text }),
    gif: input.gif,
  };

  try {
    return parseEnvelope(envelope);
  } catch {
    throw new MessageBuildError('invalid_envelope');
  }
}

/**
 * Encrypts a plaintext envelope into a base64 `0x01` blob. The key version is
 * chosen by the caller at send time, which is what makes rotation-safe outbox
 * retries possible.
 */
export async function encryptEnvelope(
  serverKey: Uint8Array,
  envelope: MessageEnvelope,
): Promise<string> {
  let valid: MessageEnvelope;
  try {
    valid = parseEnvelope(envelope);
  } catch {
    throw new MessageBuildError('invalid_envelope');
  }

  // Copy the UTF-8 bytes into a local typed array: the encoder can come from a
  // different realm (jsdom, worker) and libsodium checks `instanceof`.
  const plaintext = Uint8Array.from(utf8(serializeEnvelope(valid)));
  const blob = await encryptBlob(serverKey, plaintext);
  return bytesToBase64(blob);
}
