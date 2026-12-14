// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import { MAX_MESSAGE_CIPHERTEXT_BYTES } from './config';
import { bytesToBase64, randomBytes } from './crypto/encoding';
import type {
  EnvelopeGif,
  EnvelopeMedia,
  EnvelopeThumb,
  MessageEnvelope,
} from './envelope';
import { parseEnvelope, serializeEnvelope } from './envelope';

const ID = 'b3f1c0de-0000-4000-8000-000000000000';
const MEDIA_ID = 'b3f1c0de-0000-4000-8000-000000000001';
const THUMB_ID = 'b3f1c0de-0000-4000-8000-000000000002';
const MESSAGE_KEY = bytesToBase64(randomBytes(32));
const THUMB_KEY = bytesToBase64(randomBytes(32));

function textEnvelope(): MessageEnvelope {
  return {
    v: 1,
    id: ID,
    channelId: 3,
    senderId: 1,
    sentAt: '2026-12-10T09:00:00.000Z',
    kind: 'text',
    text: 'hello',
    media: null,
  };
}

function thumb(): EnvelopeThumb {
  return {
    id: THUMB_ID,
    key: THUMB_KEY,
    mime: 'image/webp',
    bytes: 9123,
    width: 512,
    height: 384,
  };
}

function media(): EnvelopeMedia {
  return {
    id: MEDIA_ID,
    key: MESSAGE_KEY,
    mime: 'image/webp',
    bytes: 182734,
    width: 1600,
    height: 1200,
    thumb: thumb(),
  };
}

function gif(): EnvelopeGif {
  return {
    provider: 'klipy',
    id: 'hello-hi-662',
    url: 'https://static.klipy.com/ii/example/hello.gif',
    previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
    width: 498,
    height: 498,
    title: 'Hello',
  };
}

describe('message envelope', () => {
  it('round trips a text envelope byte for byte', () => {
    const envelope = textEnvelope();
    const serialized = serializeEnvelope(envelope);

    expect(parseEnvelope(JSON.parse(serialized))).toEqual(envelope);
    expect(serializeEnvelope(parseEnvelope(JSON.parse(serialized)))).toBe(serialized);
  });

  it('round trips a media envelope with a thumbnail', () => {
    const envelope: MessageEnvelope = {
      ...textEnvelope(),
      kind: 'media',
      text: undefined,
      media: media(),
    };
    delete envelope.text;
    const serialized = serializeEnvelope(envelope);

    const parsed = parseEnvelope(JSON.parse(serialized));
    expect(parsed).toEqual(envelope);
    expect(serializeEnvelope(parsed)).toBe(serialized);
  });

  it('accepts a media envelope with optional text', () => {
    const envelope: MessageEnvelope = {
      v: 1,
      id: ID,
      channelId: 3,
      senderId: 1,
      sentAt: '2026-12-10T09:00:00Z',
      kind: 'media',
      text: 'look',
      media: media(),
    };
    expect(parseEnvelope(JSON.parse(serializeEnvelope(envelope)))).toEqual(envelope);
  });

  it('round trips a client-direct GIF envelope', () => {
    const envelope: MessageEnvelope = {
      ...textEnvelope(),
      kind: 'gif',
      text: undefined,
      media: undefined,
      gif: gif(),
    };
    delete envelope.text;
    delete envelope.media;
    const serialized = serializeEnvelope(envelope);

    const parsed = parseEnvelope(JSON.parse(serialized));
    expect(parsed).toEqual(envelope);
    expect(serializeEnvelope(parsed)).toBe(serialized);
  });

  it('does not compare channel or sender against any row', () => {
    const envelope = { ...textEnvelope(), channelId: 999, senderId: 7 };
    expect(parseEnvelope(envelope)).toEqual(envelope);
  });

  it('rejects unknown fields at every level', () => {
    expect(() => parseEnvelope({ ...textEnvelope(), extra: true })).toThrow();

    const withUnknownMedia = {
      ...textEnvelope(),
      kind: 'media',
      media: { ...media(), extra: true },
    };
    expect(() => parseEnvelope(withUnknownMedia)).toThrow();

    const withUnknownThumb = {
      ...textEnvelope(),
      kind: 'media',
      media: {
        ...media(),
        thumb: { ...thumb(), extra: true },
      },
    };
    expect(() => parseEnvelope(withUnknownThumb)).toThrow();
  });

  it('rejects a bad media key', () => {
    const shortKey = bytesToBase64(randomBytes(31));
    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: { ...media(), key: shortKey },
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: { ...media(), key: 'not-base64' },
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: {
          ...media(),
          thumb: { ...thumb(), key: shortKey },
        },
      }),
    ).toThrow();
  });

  it('rejects an unknown kind and a wrong version', () => {
    expect(() => parseEnvelope({ ...textEnvelope(), kind: 'sticker' })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), v: 2 })).toThrow();
  });

  it('rejects a GIF URL outside the provider media hosts', () => {
    for (const url of [
      'https://evil.example.com/gif.gif',
      'http://static.klipy.com/gif.gif',
      'javascript:alert(1)',
      'https://static.klipy.com.evil.example/gif.gif',
    ]) {
      expect(() =>
        parseEnvelope({
          ...textEnvelope(),
          kind: 'gif',
          text: undefined,
          gif: { ...gif(), url },
        }),
      ).toThrow();
    }
  });

  it('carries exactly one payload kind', () => {
    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'gif',
        text: undefined,
        media: media(),
        gif: gif(),
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: media(),
        gif: gif(),
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'gif',
        text: undefined,
        gif: null,
      }),
    ).toThrow();
  });

  it('requires text for text envelopes and media for media envelopes', () => {
    const noText = { ...textEnvelope() };
    delete (noText as Partial<MessageEnvelope>).text;
    expect(() => parseEnvelope(noText)).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: null,
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: undefined,
      }),
    ).toThrow();
  });

  it('rejects invalid ids, timestamps, and counts', () => {
    expect(() => parseEnvelope({ ...textEnvelope(), id: 'not-a-uuid' })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), sentAt: '' })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), sentAt: 'yesterday' })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), channelId: 0 })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), senderId: -1 })).toThrow();
    expect(() => parseEnvelope({ ...textEnvelope(), senderId: 1.5 })).toThrow();
  });

  it('rejects negative media dimensions and empty mime types', () => {
    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: { ...media(), bytes: -1 },
      }),
    ).toThrow();

    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        kind: 'media',
        media: { ...media(), mime: '' },
      }),
    ).toThrow();
  });

  it('caps text at MAX_MESSAGE_CIPHERTEXT_BYTES characters', () => {
    expect(() =>
      parseEnvelope({
        ...textEnvelope(),
        text: 'a'.repeat(MAX_MESSAGE_CIPHERTEXT_BYTES + 1),
      }),
    ).toThrow();
  });
});
