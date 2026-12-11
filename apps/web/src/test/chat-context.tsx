import type { StoredChannel, StoredMember, StoredMessage } from '../db/idb';
import type { SyncState } from '../sync/service';

/** Small builders for the M4 channel tests. */

export function makeChannel(overrides: Partial<StoredChannel> = {}): StoredChannel {
  return {
    id: 1,
    name: 'general',
    topic: null,
    position: 0,
    archivedAt: null,
    ...overrides,
  };
}

export function makeMember(overrides: Partial<StoredMember> = {}): StoredMember {
  return {
    id: 1,
    username: 'alex',
    role: 'admin',
    avatarMediaId: null,
    status: 'active',
    ...overrides,
  };
}

export function makeMessage(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    seq: 1,
    id: '00000000-0000-4000-8000-000000000001',
    channelId: 1,
    senderId: 2,
    keyVersion: 1,
    sentAt: '2026-12-11T09:00:00.000Z',
    kind: 'text',
    text: 'hello',
    media: null,
    status: 'sent',
    ...overrides,
  };
}

export function makeSyncState(overrides: Partial<SyncState> = {}): SyncState {
  return {
    syncing: false,
    caughtUp: true,
    lastSeq: 0,
    configVersion: 1,
    channels: [],
    members: [],
    unread: new Map<number, number>(),
    error: null,
    ...overrides,
  };
}
