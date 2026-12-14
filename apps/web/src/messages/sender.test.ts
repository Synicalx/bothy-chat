// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OUTBOX_RETRY_BASE_MS,
  OUTBOX_RETRY_MAX_MS,
  POLL_INTERVAL_HIDDEN_MS,
  POLL_INTERVAL_VISIBLE_MS,
} from '@bothy/shared/config';
import {
  base64ToBytes,
  decryptBlob,
  randomBytes,
} from '@bothy/shared/crypto';
import type { MessageEnvelope } from '@bothy/shared/envelope';

import { ApiClientError } from '../api/transport';
import { BOTHY_DB_NAME } from '../db/idb';
import { buildTextEnvelope } from './build';
import {
  listOutboxItems,
  updateOutboxAttempt,
} from './outbox';
import {
  OutboxSender,
  type SendApi,
  type SendKeys,
} from './sender';
import { getMessagesForChannel } from './store';

const SENT_AT = '2026-12-11T09:00:00.000Z';
const CHANNEL_ID = 2;
const SENDER_ID = 1;

function idFor(value: number): string {
  return `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

function envelope(sequence: number, text = `message ${sequence}`): MessageEnvelope {
  return buildTextEnvelope({
    channelId: CHANNEL_ID,
    senderId: SENDER_ID,
    text,
    id: idFor(sequence),
    sentAt: SENT_AT,
  });
}

function createApi() {
  return { sendMessage: vi.fn<SendApi['sendMessage']>() };
}

interface KeyHarness {
  readonly keys: {
    getKeyVersion: ReturnType<typeof vi.fn<SendKeys['getKeyVersion']>>;
    getServerKey: ReturnType<typeof vi.fn<SendKeys['getServerKey']>>;
    refresh: ReturnType<typeof vi.fn<SendKeys['refresh']>>;
  };
  readonly keysByVersion: Map<number, Uint8Array>;
  rotate(nextVersion: number, key?: Uint8Array): Uint8Array;
}

function createKeys(initialVersion = 1): KeyHarness {
  const keysByVersion = new Map<number, Uint8Array>();
  const first = randomBytes(32);
  keysByVersion.set(initialVersion, first);
  let currentVersion = initialVersion;

  const keys = {
    getKeyVersion: vi
      .fn<SendKeys['getKeyVersion']>()
      .mockImplementation(async () => currentVersion),
    getServerKey: vi
      .fn<SendKeys['getServerKey']>()
      .mockImplementation(
        async (version: number) => keysByVersion.get(version) ?? null,
      ),
    refresh: vi.fn<SendKeys['refresh']>().mockResolvedValue(undefined),
  };

  return {
    keys,
    keysByVersion,
    rotate(nextVersion: number, key = randomBytes(32)): Uint8Array {
      keysByVersion.set(nextVersion, key);
      currentVersion = nextVersion;
      keys.refresh.mockImplementation(async () => undefined);
      return key;
    },
  };
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

function sentRequest(api: ReturnType<typeof createApi>, index: number) {
  const request = api.sendMessage.mock.calls[index]?.[0];
  if (request === undefined) {
    throw new Error(`expected send call ${index}`);
  }
  return request;
}

function setVisibility(value: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => value,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function resetVisibility(): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
}

/** Yield to fake-indexeddb's real setImmediate while timers stay faked. */
function nextImmediate(): Promise<void> {
  return new Promise((resolve) => {
    const immediate = (
      globalThis as {
        setImmediate?: (callback: () => void) => unknown;
      }
    ).setImmediate;

    if (immediate !== undefined) {
      immediate(resolve);
      return;
    }
    queueMicrotask(resolve);
  });
}

async function settle(times = 80): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await nextImmediate();
  }
}

beforeEach(async () => {
  await deleteDatabase();
  resetVisibility();
});

afterEach(() => {
  vi.useRealTimers();
  resetVisibility();
});

describe('OutboxSender send path', () => {
  it('removes the item and stores a sent message on success', async () => {
    const api = createApi();
    api.sendMessage.mockResolvedValue({
      seq: 7,
      createdAt: SENT_AT,
      keyVersion: 1,
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);
    const message = envelope(1, 'hello');

    await sender.enqueue(message);
    await expect(listOutboxItems()).resolves.toHaveLength(1);

    const state = await sender.drain();
    expect(state).toMatchObject({ sending: false, needsUnlock: false });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);

    const request = sentRequest(api, 0);
    expect(request).toMatchObject({
      id: message.id,
      channelId: CHANNEL_ID,
      keyVersion: 1,
    });
    const blob = base64ToBytes(request.ciphertext);
    expect(blob?.[0]).toBe(0x01);

    await expect(listOutboxItems()).resolves.toEqual([]);
    await expect(getMessagesForChannel(CHANNEL_ID)).resolves.toEqual([
      {
        seq: 7,
        id: message.id,
        channelId: CHANNEL_ID,
        senderId: SENDER_ID,
        keyVersion: 1,
        sentAt: SENT_AT,
        kind: 'text',
        text: 'hello',
        media: null,
        gif: null,
        status: 'sent',
      },
    ]);
  });

  it('is idempotent when the same id and seq come back again', async () => {
    const api = createApi();
    api.sendMessage.mockResolvedValue({
      seq: 7,
      createdAt: SENT_AT,
      keyVersion: 1,
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);
    const message = envelope(1, 'hello');

    await sender.enqueue(message);
    await sender.drain();
    await sender.enqueue(message);
    await sender.drain();

    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    const stored = await getMessagesForChannel(CHANNEL_ID);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.seq).toBe(7);
  });

  it('encrypts at send time, so the outbox only ever holds plaintext', async () => {
    const api = createApi();
    api.sendMessage.mockResolvedValue({
      seq: 7,
      createdAt: SENT_AT,
      keyVersion: 1,
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1, 'plain at rest'));
    const [queued] = await listOutboxItems();
    expect(queued?.envelope.text).toBe('plain at rest');
    expect(
      queued === undefined
        ? undefined
        : (queued as unknown as Record<string, unknown>).ciphertext,
    ).toBeUndefined();

    await sender.drain();
  });
});

describe('OutboxSender failure handling', () => {
  it('schedules backoff on a network failure and keeps the item', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));

    const api = createApi();
    api.sendMessage.mockRejectedValue(new ApiClientError('network'));
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    const state = await sender.drain();

    expect(state.lastError).toBe('network');
    expect(state.sending).toBe(false);

    const items = await listOutboxItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      attempts: 1,
      lastError: 'network',
    });
    expect(items[0]?.nextAttemptAt).toBe(
      Date.now() + OUTBOX_RETRY_BASE_MS,
    );

    // It is not due yet, so an immediate drain sends nothing.
    api.sendMessage.mockClear();
    await sender.drain();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('caps the backoff at the shared maximum', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));

    const api = createApi();
    api.sendMessage.mockRejectedValue(new ApiClientError('network'));
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    await sender.drain();
    const first = await listOutboxItems();

    // Force a high attempt count through the public retry then a fresh failure.
    if (first[0] !== undefined) {
      await updateOutboxAttempt(first[0].id, 40, 0);
    }

    await sender.drain();
    const after = await listOutboxItems();
    expect(after[0]?.nextAttemptAt).toBe(Date.now() + OUTBOX_RETRY_MAX_MS);
  });

  it('retry clears the error and sends immediately', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));

    const api = createApi();
    api.sendMessage.mockRejectedValueOnce(new ApiClientError('network'));
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    const message = await sender.enqueue(envelope(1));
    await sender.drain();
    expect((await listOutboxItems())[0]?.lastError).toBe('network');

    api.sendMessage.mockResolvedValueOnce({
      seq: 11,
      createdAt: SENT_AT,
      keyVersion: 1,
    });

    const state = await sender.retry(message.id);
    expect(state.lastError).toBeNull();
    await expect(listOutboxItems()).resolves.toEqual([]);
    await expect(getMessagesForChannel(CHANNEL_ID)).resolves.toHaveLength(1);
  });

  it('keeps a network error on a later row after an earlier success', async () => {
    const api = createApi();
    let call = 0;
    api.sendMessage.mockImplementation(async (input) => {
      call += 1;
      if (call === 2) {
        throw new ApiClientError('network');
      }
      return { seq: call, createdAt: SENT_AT, keyVersion: input.keyVersion };
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    await sender.enqueue(envelope(2));
    const state = await sender.drain();

    expect(state.lastError).toBe('network');
    await expect(getMessagesForChannel(CHANNEL_ID)).resolves.toHaveLength(1);
    await expect(listOutboxItems()).resolves.toHaveLength(1);
  });

  it('refreshes, re-encrypts, and retries once on a key rotation', async () => {
    const api = createApi();
    api.sendMessage.mockImplementation(async (input) => {
      if (input.keyVersion === 1) {
        throw new ApiClientError('api', 'key_rotation_required');
      }
      return { seq: 9, createdAt: SENT_AT, keyVersion: input.keyVersion };
    });
    const harness = createKeys();

    const sender = new OutboxSender(api, harness.keys);
    const message = await sender.enqueue(envelope(1, 'rotate me'));

    // The rotation lands after the sender reads v1, when the server rejects it.
    harness.keys.refresh.mockImplementation(async () => {
      harness.rotate(2);
    });

    const state = await sender.drain();
    expect(state.lastError).toBeNull();
    expect(harness.keys.refresh).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls.map((call) => call[0].keyVersion)).toEqual([
      1, 2,
    ]);

    const v2Key = harness.keysByVersion.get(2);
    if (v2Key === undefined) {
      throw new Error('missing v2 key');
    }
    const blob = base64ToBytes(sentRequest(api, 1).ciphertext);
    if (blob === null) {
      throw new Error('expected base64');
    }
    const plaintext = await decryptBlob(v2Key, blob);
    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as {
      text?: string;
    };
    expect(parsed.text).toBe('rotate me');

    await expect(listOutboxItems()).resolves.toEqual([]);
    const stored = await getMessagesForChannel(CHANNEL_ID);
    expect(stored[0]).toMatchObject({ seq: 9, id: message.id, keyVersion: 2 });
  });

  it('re-encrypts every queued item under the new version after a rotation', async () => {
    const api = createApi();
    let seq = 20;
    api.sendMessage.mockImplementation(async (input) => {
      if (input.keyVersion === 1) {
        throw new ApiClientError('api', 'key_rotation_required');
      }
      seq += 1;
      return { seq, createdAt: SENT_AT, keyVersion: input.keyVersion };
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1, 'first'));
    await sender.enqueue(envelope(2, 'second'));
    harness.keys.refresh.mockImplementation(async () => {
      harness.rotate(2);
    });

    const state = await sender.drain();
    expect(state.lastError).toBeNull();
    expect(harness.keys.refresh).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls.map((call) => call[0].keyVersion)).toEqual([
      1, 2, 2,
    ]);

    await expect(listOutboxItems()).resolves.toEqual([]);
    const stored = await getMessagesForChannel(CHANNEL_ID);
    expect(stored.map((message) => message.id)).toEqual([
      idFor(1),
      idFor(2),
    ]);
    expect(stored.every((message) => message.keyVersion === 2)).toBe(true);
  });

  it('marks an archived channel and stops retrying it automatically', async () => {
    const api = createApi();
    api.sendMessage.mockRejectedValue(
      new ApiClientError('api', 'channel_archived'),
    );
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    const state = await sender.drain();

    // The row's error is the archived signal; the global state is not an error.
    expect(state.lastError).toBeNull();
    const items = await listOutboxItems();
    expect(items[0]?.lastError).toBe('channel_archived');
    expect(items[0]?.nextAttemptAt).toBe(Number.MAX_SAFE_INTEGER);

    api.sendMessage.mockClear();
    await sender.drain();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('stops on unauthorized and leaves the row queued', async () => {
    const api = createApi();
    api.sendMessage.mockRejectedValue(
      new ApiClientError('api', 'unauthorized'),
    );
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    const state = await sender.drain();

    expect(state.lastError).toBe('unauthorized');
    const items = await listOutboxItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ attempts: 0, nextAttemptAt: 0 });
    expect(items[0]?.lastError).toBeUndefined();
  });

  it('sets needsUnlock and leaves rows queued when no key is held', async () => {
    const api = createApi();
    const keys = {
      getKeyVersion: vi.fn<SendKeys['getKeyVersion']>().mockResolvedValue(1),
      getServerKey: vi.fn<SendKeys['getServerKey']>().mockResolvedValue(null),
      refresh: vi.fn<SendKeys['refresh']>().mockResolvedValue(undefined),
    };
    const sender = new OutboxSender(api, keys);

    await sender.enqueue(envelope(1));
    const state = await sender.drain();

    expect(state.needsUnlock).toBe(true);
    expect(api.sendMessage).not.toHaveBeenCalled();
    await expect(listOutboxItems()).resolves.toHaveLength(1);
  });

  it('does not schedule a retry after a second rotation rejection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));

    const api = createApi();
    api.sendMessage.mockRejectedValue(
      new ApiClientError('api', 'key_rotation_required'),
    );
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    const state = await sender.drain();

    expect(state.lastError).toBeNull();
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    const item = (await listOutboxItems())[0];
    expect(item?.lastError).toBe('key_rotation_required');
    expect(item?.attempts).toBe(1);
    expect(item?.nextAttemptAt).toBe(Date.now() + OUTBOX_RETRY_BASE_MS);
  });
});

describe('OutboxSender polling', () => {
  it('drains immediately, polls visible/hidden, drains on online, and stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const api = createApi();
    let seq = 30;
    api.sendMessage.mockImplementation(async (input) => {
      seq += 1;
      return { seq, createdAt: SENT_AT, keyVersion: input.keyVersion };
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);
    const states: number[] = [];

    try {
      sender.start((state) => states.push(state.items.length));
      await settle();
      expect(api.sendMessage).not.toHaveBeenCalled();

      await sender.enqueue(envelope(1));
      await settle();
      expect(api.sendMessage).not.toHaveBeenCalled();
      // The pending row reaches subscribers without a send.
      expect(states).toContain(1);

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS);
      await settle();
      expect(api.sendMessage).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await settle();
      await sender.enqueue(envelope(2));
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS);
      await settle();
      expect(api.sendMessage).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(
        POLL_INTERVAL_HIDDEN_MS - POLL_INTERVAL_VISIBLE_MS,
      );
      await settle();
      expect(api.sendMessage).toHaveBeenCalledTimes(2);

      await sender.enqueue(envelope(3));
      window.dispatchEvent(new Event('online'));
      await settle();
      expect(api.sendMessage).toHaveBeenCalledTimes(3);

      sender.stop();
      await sender.enqueue(envelope(4));
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS * 2);
      await settle();
      expect(api.sendMessage).toHaveBeenCalledTimes(3);
    } finally {
      await settle();
      sender.stop();
      vi.useRealTimers();
    }
  });

  it('shares one in-flight drain instead of overlapping', async () => {
    const api = createApi();
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.sendMessage.mockImplementation(async () => {
      await pending;
      return { seq: 5, createdAt: SENT_AT, keyVersion: 1 };
    });
    const harness = createKeys();
    const sender = new OutboxSender(api, harness.keys);

    await sender.enqueue(envelope(1));
    const first = sender.drain();
    const second = sender.drain();
    expect(second).toBe(first);

    release?.();
    await first;
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });
});
