// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelSummary, ChannelsResponse, SyncResponse } from '@bothy/shared';
import {
  POLL_INTERVAL_HIDDEN_MS,
  POLL_INTERVAL_VISIBLE_MS,
  PAGE_SIZE,
} from '@bothy/shared/config';
import {
  bytesToBase64,
  encryptBlob,
  randomBytes,
  utf8,
} from '@bothy/shared/crypto';
import { serializeEnvelope } from '@bothy/shared/envelope';

import type { MemberSummary } from '../api/schemas';
import { ApiClientError } from '../api/transport';
import { BOTHY_DB_NAME, openBothyDb } from '../db/idb';
import { getLastSeq, getMessagesForChannel, markChannelRead } from '../messages/store';
import { SyncService, type SyncApi, type SyncKeys, type SyncState } from './service';

const CHANNEL: ChannelSummary = {
  id: 2,
  name: 'general',
  topic: null,
  position: 0,
  archivedAt: null,
};

const MEMBER: MemberSummary = {
  id: 3,
  username: 'sam',
  role: 'member',
  avatarMediaId: null,
  status: 'active',
};

const MESSAGE_ID = '00000000-0000-4000-8000-000000000001';
const SENT_AT = '2026-12-11T09:00:00.000Z';

interface TestApi extends SyncApi {
  getSync: ReturnType<typeof vi.fn<SyncApi['getSync']>>;
  getChannels: ReturnType<typeof vi.fn<SyncApi['getChannels']>>;
  getMembers: ReturnType<typeof vi.fn<SyncApi['getMembers']>>;
}

interface TestKeys extends SyncKeys {
  getServerKey: ReturnType<typeof vi.fn<SyncKeys['getServerKey']>>;
  grantPending: ReturnType<typeof vi.fn<SyncKeys['grantPending']>>;
}

function createApi(): TestApi {
  return {
    getSync: vi.fn<SyncApi['getSync']>(),
    getChannels: vi.fn<SyncApi['getChannels']>(),
    getMembers: vi.fn<SyncApi['getMembers']>(),
  };
}

function createKeys(serverKeys: ReadonlyMap<number, Uint8Array> = new Map()): TestKeys {
  return {
    getServerKey: vi.fn<SyncKeys['getServerKey']>().mockImplementation(
      async (version: number) => serverKeys.get(version) ?? null,
    ),
    grantPending: vi.fn<SyncKeys['grantPending']>().mockResolvedValue({
      written: 0,
      skipped: 0,
    }),
  };
}

function syncResponse(overrides: Partial<SyncResponse> = {}): SyncResponse {
  return {
    messages: [],
    hasMore: false,
    configVersion: 1,
    keyVersion: 1,
    rotationState: 'idle',
    grantsPending: false,
    ...overrides,
  };
}

function channelsResponse(): ChannelsResponse {
  return { channels: [CHANNEL] };
}

function membersResponse(): { members: readonly MemberSummary[] } {
  return { members: [MEMBER] };
}

/**
 * jsdom's TextEncoder returns a Uint8Array from its own realm, which libsodium
 * rejects with `instanceof`. Copy it into a local typed array before encrypting.
 */
function plaintextBytes(value: string): Uint8Array {
  return Uint8Array.from(utf8(value));
}

async function encryptedRow(
  key: Uint8Array,
  overrides: {
    seq?: number;
    channelId?: number;
    senderId?: number;
    keyVersion?: number;
    text?: string;
  } = {},
) {
  const seq = overrides.seq ?? 43;
  const channelId = overrides.channelId ?? CHANNEL.id;
  const senderId = overrides.senderId ?? MEMBER.id;
  const keyVersion = overrides.keyVersion ?? 1;
  const text = overrides.text ?? 'hello';

  const envelope = {
    v: 1 as const,
    id: MESSAGE_ID,
    channelId,
    senderId,
    sentAt: SENT_AT,
    kind: 'text' as const,
    text,
  };
  const blob = await encryptBlob(key, plaintextBytes(serializeEnvelope(envelope)));

  return {
    seq,
    id: MESSAGE_ID,
    channelId,
    senderId,
    keyVersion,
    ciphertext: bytesToBase64(blob),
    createdAt: SENT_AT,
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

/**
 * fake-indexeddb schedules its callbacks on Node's real setImmediate, which the
 * fake timer clock does not advance. Yield to the real event loop so the sync
 * run can make progress between timer ticks.
 */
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

async function settle(times = 100): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await nextImmediate();
  }
}

async function settleUntil(
  predicate: () => boolean,
  maxTurns = 200,
): Promise<void> {
  for (let turn = 0; turn < maxTurns; turn += 1) {
    if (predicate()) {
      return;
    }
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

describe('SyncService pages and messages', () => {
  it('stores a decrypted message and advances the persisted cursor', async () => {
    const key = randomBytes(32);
    const row = await encryptedRow(key);

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    const state = await service.syncOnce();

    expect(state.error).toBeNull();
    expect(state.syncing).toBe(false);
    expect(state.caughtUp).toBe(true);
    expect(state.lastSeq).toBe(43);
    expect(state.channels).toEqual([CHANNEL]);
    expect(state.members).toEqual([MEMBER]);

    const stored = await getMessagesForChannel(CHANNEL.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      seq: 43,
      senderId: MEMBER.id,
      keyVersion: 1,
      text: 'hello',
    });
    await expect(getLastSeq()).resolves.toBe(43);
    expect(api.getSync).toHaveBeenCalledWith(0, PAGE_SIZE);
  });

  it('keeps an unread count for a message that is not marked read', async () => {
    const key = randomBytes(32);
    const row = await encryptedRow(key);

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    const state = await service.syncOnce();

    expect(state.unread.get(CHANNEL.id)).toBe(1);

    await markChannelRead(CHANNEL.id);
    const afterRead = await service.refreshUnread();
    expect(afterRead.unread.get(CHANNEL.id)).toBe(0);
  });

  it('loops pages in catchUp and advances `since` between calls', async () => {
    const key = randomBytes(32);
    const first = await encryptedRow(key, { seq: 5 });
    const second = await encryptedRow(key, { seq: 6 });

    const api = createApi();
    api.getSync
      .mockResolvedValueOnce(syncResponse({ messages: [first], hasMore: true }))
      .mockResolvedValueOnce(syncResponse({ messages: [second], hasMore: false }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    const state = await service.catchUp();

    expect(api.getSync.mock.calls).toEqual([
      [0, PAGE_SIZE],
      [5, PAGE_SIZE],
    ]);
    expect(state.caughtUp).toBe(true);
    expect(state.lastSeq).toBe(6);

    const stored = await getMessagesForChannel(CHANNEL.id);
    expect(stored.map((message) => message.seq)).toEqual([5, 6]);
  });

  it('stores a decrypt-failed placeholder and still advances the cursor', async () => {
    const row = {
      seq: 9,
      id: MESSAGE_ID,
      channelId: CHANNEL.id,
      senderId: MEMBER.id,
      keyVersion: 4,
      ciphertext: bytesToBase64(utf8('opaque')),
      createdAt: SENT_AT,
    };

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys());
    const state = await service.syncOnce();

    expect(state.lastSeq).toBe(9);
    const stored = await getMessagesForChannel(CHANNEL.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.decryptFailed).toBe(true);
    expect(stored[0]?.text).toBe('');
    await expect(getLastSeq()).resolves.toBe(9);
  });

  it('drops a row whose envelope channel does not match', async () => {
    const key = randomBytes(32);
    const encrypted = await encryptedRow(key, { channelId: CHANNEL.id + 1 });
    // Keep the server row on the real channel while the envelope names another.
    const row = { ...encrypted, channelId: CHANNEL.id };

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    const state = await service.syncOnce();

    expect(state.lastSeq).toBe(43);
    await expect(getMessagesForChannel(CHANNEL.id)).resolves.toEqual([]);
  });

  it('overwrites a duplicate seq instead of duplicating it', async () => {
    const key = randomBytes(32);
    const row = await encryptedRow(key, { text: 'first' });

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    await service.syncOnce();
    await service.syncOnce();

    const stored = await getMessagesForChannel(CHANNEL.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.seq).toBe(43);
  });
});

describe('SyncService config refresh', () => {
  it('fetches channels and members when configVersion changes', async () => {
    const api = createApi();
    api.getSync
      .mockResolvedValueOnce(syncResponse({ configVersion: 1 }))
      .mockResolvedValueOnce(syncResponse({ configVersion: 1 }))
      .mockResolvedValueOnce(syncResponse({ configVersion: 2 }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys());

    await service.syncOnce();
    expect(api.getChannels).toHaveBeenCalledTimes(1);
    expect(api.getMembers).toHaveBeenCalledTimes(1);
    expect(service.getState().configVersion).toBe(1);

    await service.syncOnce();
    expect(api.getChannels).toHaveBeenCalledTimes(1);

    await service.syncOnce();
    expect(api.getChannels).toHaveBeenCalledTimes(2);
    expect(api.getMembers).toHaveBeenCalledTimes(2);
    expect(service.getState().configVersion).toBe(2);
  });

  it('refills the mirror when the cache is empty even at the same version', async () => {
    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ configVersion: 1 }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    // Pre-set a version but leave the lists empty.
    const database = await openBothyDb();
    try {
      await database.put('meta', { key: 'configVersion', value: '1' });
    } finally {
      database.close();
    }

    const service = new SyncService(api, createKeys());
    await service.syncOnce();

    expect(api.getChannels).toHaveBeenCalledTimes(1);
    expect(service.getState().channels).toEqual([CHANNEL]);
  });
});

describe('SyncService grants and errors', () => {
  it('runs the grant loop when grantsPending is true', async () => {
    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ grantsPending: true }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const keys = createKeys();
    const service = new SyncService(api, keys);
    const state = await service.syncOnce();

    expect(keys.grantPending).toHaveBeenCalledTimes(1);
    expect(state.error).toBeNull();
  });

  it('swallows a transient grant failure', async () => {
    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse({ grantsPending: true }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const keys = createKeys();
    keys.grantPending.mockRejectedValue(new ApiClientError('network'));

    const service = new SyncService(api, keys);
    const state = await service.syncOnce();

    expect(state.error).toBeNull();
    expect(state.caughtUp).toBe(true);
  });

  it('maps a 401 to unauthorized without throwing', async () => {
    const api = createApi();
    api.getSync.mockRejectedValue(new ApiClientError('api', 'unauthorized'));

    const service = new SyncService(api, createKeys());
    const state = await service.syncOnce();

    expect(state.error).toBe('unauthorized');
    expect(state.syncing).toBe(false);
    expect(api.getChannels).not.toHaveBeenCalled();
  });

  it('maps network and invalid responses to network and keeps the last state', async () => {
    const key = randomBytes(32);
    const row = await encryptedRow(key);

    const api = createApi();
    api.getSync.mockResolvedValueOnce(syncResponse({ messages: [row] }));
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys(new Map([[1, key]])));
    const first = await service.syncOnce();

    api.getSync.mockRejectedValueOnce(new ApiClientError('network'));
    const offline = await service.syncOnce();

    expect(offline.error).toBe('network');
    expect(offline.lastSeq).toBe(first.lastSeq);
    expect(offline.channels).toEqual(first.channels);
    expect(offline.members).toEqual(first.members);

    api.getSync.mockRejectedValueOnce(new ApiClientError('invalid_response'));
    const invalid = await service.syncOnce();

    expect(invalid.error).toBe('network');
    expect(invalid.lastSeq).toBe(first.lastSeq);
  });
});

describe('SyncService timer loop', () => {
  it('polls on the visible interval, backs off hidden, resumes, and stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const api = createApi();
    api.getSync.mockResolvedValue(syncResponse());
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys());
    const states: SyncState[] = [];

    try {
      service.start((state) => states.push(state));
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(1);
      expect(states.at(-1)?.syncing).toBe(false);

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS);
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(2);

      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS);
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(
        POLL_INTERVAL_HIDDEN_MS - POLL_INTERVAL_VISIBLE_MS,
      );
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(3);

      setVisibility('visible');
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(4);

      service.stop();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_VISIBLE_MS * 2);
      await settle();
      expect(api.getSync).toHaveBeenCalledTimes(4);
    } finally {
      await settle();
      service.stop();
      vi.useRealTimers();
    }
  });

  it('shares an in-flight run instead of overlapping one', async () => {
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    const api = createApi();
    api.getSync.mockImplementation(async () => {
      await pending;
      return syncResponse();
    });
    api.getChannels.mockResolvedValue(channelsResponse());
    api.getMembers.mockResolvedValue(membersResponse());

    const service = new SyncService(api, createKeys());

    const first = service.syncOnce();
    const second = service.catchUp();
    expect(second).toBe(first);

    await settleUntil(() => api.getSync.mock.calls.length === 1);
    expect(api.getSync).toHaveBeenCalledTimes(1);

    release?.();
    const state = await first;
    expect(state.error).toBeNull();
    expect(api.getSync).toHaveBeenCalledTimes(1);
  });
});
