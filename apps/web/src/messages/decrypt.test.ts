// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';
import type { SyncMessage } from '@bothy/shared';
import {
  base64ToBytes,
  bytesToBase64,
  encryptBlob,
  randomBytes,
  utf8,
} from '@bothy/shared/crypto';
import { serializeEnvelope, type MessageEnvelope } from '@bothy/shared/envelope';

import { decryptSyncMessage } from './decrypt';

const SENDER = 3;
const CHANNEL = 2;
const MESSAGE_ID = '00000000-0000-4000-8000-000000000001';
const SENT_AT = '2026-12-11T09:00:00.000Z';

function serverKey(): Uint8Array {
  return randomBytes(32);
}

/**
 * jsdom's TextEncoder returns a Uint8Array from its own realm, which libsodium
 * rejects with `instanceof`. Copy it into a local typed array before encrypting.
 */
function plaintextBytes(value: string): Uint8Array {
  return Uint8Array.from(utf8(value));
}

function envelope(overrides: Partial<MessageEnvelope> = {}): MessageEnvelope {
  return {
    v: 1,
    id: MESSAGE_ID,
    channelId: CHANNEL,
    senderId: SENDER,
    sentAt: SENT_AT,
    kind: 'text',
    text: 'hello from the other side',
    ...overrides,
  };
}

async function ciphertext(
  key: Uint8Array,
  plaintext: Uint8Array,
): Promise<string> {
  return bytesToBase64(await encryptBlob(key, plaintext));
}

async function rowFor(
  key: Uint8Array,
  plaintext: Uint8Array,
  overrides: Partial<SyncMessage> = {},
): Promise<SyncMessage> {
  return {
    seq: 43,
    id: MESSAGE_ID,
    channelId: CHANNEL,
    senderId: SENDER,
    keyVersion: 2,
    ciphertext: await ciphertext(key, plaintext),
    createdAt: SENT_AT,
    ...overrides,
  };
}

describe('decryptSyncMessage', () => {
  it('decrypts a valid envelope with the matching server key', async () => {
    const key = serverKey();
    const row = await rowFor(key, plaintextBytes(serializeEnvelope(envelope())));

    await expect(decryptSyncMessage(row, key)).resolves.toEqual({
      seq: 43,
      id: MESSAGE_ID,
      channelId: CHANNEL,
      senderId: SENDER,
      keyVersion: 2,
      sentAt: SENT_AT,
      kind: 'text',
      text: 'hello from the other side',
      media: null,
      gif: null,
      status: 'sent',
    });
  });

  it('keeps a media envelope and its key material in the local row', async () => {
    const key = serverKey();
    const media = {
      id: '00000000-0000-4000-8000-000000000002',
      key: bytesToBase64(randomBytes(32)),
      mime: 'image/png',
      bytes: 128,
      width: 10,
      height: 20,
      thumb: null,
    };
    const row = await rowFor(
      key,
      plaintextBytes(serializeEnvelope(envelope({ kind: 'media', text: undefined, media }))),
    );

    const stored = await decryptSyncMessage(row, key);
    expect(stored?.kind).toBe('media');
    expect(stored?.text).toBeNull();
    expect(stored?.media).toEqual(media);
  });

  it('returns a decrypt-failed placeholder for the wrong key', async () => {
    const key = serverKey();
    const row = await rowFor(key, plaintextBytes(serializeEnvelope(envelope())));

    const stored = await decryptSyncMessage(row, serverKey());

    expect(stored).toEqual({
      seq: 43,
      id: MESSAGE_ID,
      channelId: CHANNEL,
      senderId: SENDER,
      keyVersion: 2,
      sentAt: SENT_AT,
      kind: 'text',
      text: '',
      media: null,
      gif: null,
      status: 'sent',
      decryptFailed: true,
    });
  });

  it('returns a placeholder when no server key is cached', async () => {
    const key = serverKey();
    const row = await rowFor(key, plaintextBytes(serializeEnvelope(envelope())));

    const stored = await decryptSyncMessage(row, null);
    expect(stored?.decryptFailed).toBe(true);
    expect(stored?.seq).toBe(43);
  });

  it('returns a placeholder for malformed JSON', async () => {
    const key = serverKey();
    const row = await rowFor(key, plaintextBytes('this is not json'));

    const stored = await decryptSyncMessage(row, key);
    expect(stored?.decryptFailed).toBe(true);
  });

  it('returns a placeholder for malformed base64', async () => {
    const key = serverKey();
    const row: SyncMessage = {
      seq: 1,
      id: MESSAGE_ID,
      channelId: CHANNEL,
      senderId: SENDER,
      keyVersion: 1,
      ciphertext: 'not base64!',
      createdAt: SENT_AT,
    };

    const stored = await decryptSyncMessage(row, key);
    expect(stored?.decryptFailed).toBe(true);
  });

  it('drops a row whose envelope channel does not match', async () => {
    const key = serverKey();
    const row = await rowFor(
      key,
      plaintextBytes(serializeEnvelope(envelope({ channelId: CHANNEL + 1 }))),
    );

    await expect(decryptSyncMessage(row, key)).resolves.toBeNull();
  });

  it('drops a row whose envelope sender does not match', async () => {
    const key = serverKey();
    const row = await rowFor(
      key,
      plaintextBytes(serializeEnvelope(envelope({ senderId: SENDER + 1 }))),
    );

    await expect(decryptSyncMessage(row, key)).resolves.toBeNull();
  });

  it('never throws on a tampered tag', async () => {
    const key = serverKey();
    const row = await rowFor(key, plaintextBytes(serializeEnvelope(envelope())));
    const blob = base64ToBytes(row.ciphertext);
    if (blob === null) {
      throw new Error('Expected ciphertext to decode');
    }
    blob[blob.length - 1] = (blob[blob.length - 1] ?? 0) ^ 0xff;

    const stored = await decryptSyncMessage(
      { ...row, ciphertext: bytesToBase64(blob) },
      key,
    );
    expect(stored?.decryptFailed).toBe(true);
  });
});
