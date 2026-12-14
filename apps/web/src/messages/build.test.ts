// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';
import {
  BLOB_VERSION,
  base64ToBytes,
  bytesToBase64,
  randomBytes,
} from '@bothy/shared/crypto';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

import { decryptSyncMessage } from './decrypt';
import {
  MessageBuildError,
  buildMediaEnvelope,
  buildTextEnvelope,
  encryptEnvelope,
} from './build';

const CHANNEL_ID = 3;
const SENDER_ID = 1;
const SENT_AT = '2026-12-11T09:00:00.000Z';
const ID = 'b3f1c0de-0000-4000-8000-000000000000';

describe('buildTextEnvelope', () => {
  it('builds a complete text envelope with defaults', () => {
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text: 'hello',
    });

    expect(envelope).toMatchObject({
      v: 1,
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      kind: 'text',
      text: 'hello',
      media: null,
    });
    expect(envelope.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(Number.isNaN(Date.parse(envelope.sentAt))).toBe(false);
  });

  it('preserves the envelope id and sentAt when supplied', () => {
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text: 'hello',
      id: ID,
      sentAt: SENT_AT,
    });

    expect(envelope.id).toBe(ID);
    expect(envelope.sentAt).toBe(SENT_AT);
  });

  it('preserves text exactly, without trimming or folding', () => {
    const text = '  line one\n\tline two  \n';
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text,
    });

    expect(envelope.text).toBe(text);
  });

  it('rejects empty text', () => {
    expect(() =>
      buildTextEnvelope({
        channelId: CHANNEL_ID,
        senderId: SENDER_ID,
        text: '',
      }),
    ).toThrow(MessageBuildError);

    try {
      buildTextEnvelope({ channelId: CHANNEL_ID, senderId: SENDER_ID, text: '' });
    } catch (error) {
      expect((error as MessageBuildError).code).toBe('empty_text');
    }
  });

  it('rejects text over the shared bound', () => {
    expect(() =>
      buildTextEnvelope({
        channelId: CHANNEL_ID,
        senderId: SENDER_ID,
        text: 'x'.repeat(MAX_MESSAGE_CIPHERTEXT_BYTES + 1),
      }),
    ).toThrow(MessageBuildError);
  });

  it('rejects an invalid channel or sender', () => {
    expect(() =>
      buildTextEnvelope({ channelId: 0, senderId: SENDER_ID, text: 'hello' }),
    ).toThrow(MessageBuildError);
    expect(() =>
      buildTextEnvelope({
        channelId: CHANNEL_ID,
        senderId: -1,
        text: 'hello',
      }),
    ).toThrow(MessageBuildError);
  });
});

describe('buildMediaEnvelope', () => {
  const media = {
    id: '00000000-0000-4000-8000-000000000010',
    key: bytesToBase64(randomBytes(32)),
    mime: 'image/webp',
    bytes: 1024,
    width: 1600,
    height: 1200,
  };

  it('builds a media envelope with an optional caption', () => {
    const envelope = buildMediaEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      media,
      text: 'look at this',
      id: ID,
      sentAt: SENT_AT,
    });

    expect(envelope).toMatchObject({
      v: 1,
      id: ID,
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      sentAt: SENT_AT,
      kind: 'media',
      text: 'look at this',
      media,
    });
  });

  it('omits an empty caption rather than sending an empty string', () => {
    const envelope = buildMediaEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      media,
      text: '',
    });

    expect(envelope.text).toBeUndefined();
    expect(envelope.media).toEqual(media);
  });

  it('rejects media whose key is not 32 base64 bytes', () => {
    expect(() =>
      buildMediaEnvelope({
        channelId: CHANNEL_ID,
        senderId: SENDER_ID,
        media: { ...media, key: bytesToBase64(randomBytes(31)) },
      }),
    ).toThrow(MessageBuildError);
  });
});

describe('encryptEnvelope', () => {
  it('produces a base64 0x01 blob that the sync decryptor opens', async () => {
    const key = randomBytes(32);
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text: 'hello',
      id: ID,
      sentAt: SENT_AT,
    });

    const ciphertext = await encryptEnvelope(key, envelope);
    const blob = base64ToBytes(ciphertext);
    expect(blob).not.toBeNull();
    if (blob === null) {
      throw new Error('expected base64');
    }
    expect(blob[0]).toBe(BLOB_VERSION);

    const decrypted = await decryptSyncMessage(
      {
        seq: 44,
        id: envelope.id,
        channelId: envelope.channelId,
        senderId: envelope.senderId,
        keyVersion: 1,
        ciphertext,
        createdAt: SENT_AT,
      },
      key,
    );

    expect(decrypted).not.toBeNull();
    expect(decrypted).toMatchObject({
      seq: 44,
      id: ID,
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      keyVersion: 1,
      sentAt: SENT_AT,
      kind: 'text',
      text: 'hello',
      media: null,
      status: 'sent',
    });
    expect(decrypted?.decryptFailed).toBeUndefined();
  });

  it('encrypts a different nonce each time for the same plaintext', async () => {
    const key = randomBytes(32);
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text: 'hello',
      id: ID,
      sentAt: SENT_AT,
    });

    const first = await encryptEnvelope(key, envelope);
    const second = await encryptEnvelope(key, envelope);

    expect(first).not.toBe(second);
    expect(base64ToBytes(first)?.slice(1, 25)).not.toEqual(
      base64ToBytes(second)?.slice(1, 25),
    );
  });

  it('refuses an envelope that does not match the shared schema', async () => {
    const key = randomBytes(32);
    await expect(
      encryptEnvelope(key, {
        v: 1,
        id: 'not-a-uuid',
        channelId: 1,
        senderId: 1,
        sentAt: SENT_AT,
        kind: 'text',
        text: 'hello',
      }),
    ).rejects.toBeInstanceOf(MessageBuildError);
  });

  it('round trips a tampered blob to a decrypt failure', async () => {
    const key = randomBytes(32);
    const envelope = buildTextEnvelope({
      channelId: CHANNEL_ID,
      senderId: SENDER_ID,
      text: 'hello',
      id: ID,
      sentAt: SENT_AT,
    });
    const ciphertext = await encryptEnvelope(key, envelope);
    const blob = base64ToBytes(ciphertext);
    if (blob === null) {
      throw new Error('expected base64');
    }
    const last = blob.length - 1;
    blob[last] = (blob[last] ?? 0) ^ 0xff;

    const decrypted = await decryptSyncMessage(
      {
        seq: 1,
        id: envelope.id,
        channelId: envelope.channelId,
        senderId: envelope.senderId,
        keyVersion: 1,
        ciphertext: bytesToBase64(blob),
        createdAt: SENT_AT,
      },
      key,
    );

    expect(decrypted?.decryptFailed).toBe(true);
  });
});
