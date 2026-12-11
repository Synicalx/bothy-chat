import type {
  StoredChannel,
  StoredMember,
  StoredMessage,
  StoredOutboxItem,
} from '../db/idb';
import type { EnvelopeMedia } from '@bothy/shared/envelope';
import { buildMediaEnvelope, buildTextEnvelope } from '../messages/build';
import type { OutboxState } from '../messages/sender';
import type { SyncState } from '../sync/service';

/** Small builders for the channel, timeline, and outbox tests. */

/** A shape-valid envelope media entry; the key is a placeholder, not real crypto. */
export function makeEnvelopeMedia(
  overrides: Partial<EnvelopeMedia> = {},
): EnvelopeMedia {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    mime: 'image/png',
    bytes: 1024,
    width: 640,
    height: 480,
    ...overrides,
  };
}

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

let outboxCounter = 0;

export interface OutboxItemOverrides {
  readonly id?: string;
  readonly channelId?: number;
  readonly senderId?: number;
  readonly text?: string;
  readonly media?: EnvelopeMedia | null;
  readonly sentAt?: string;
  readonly createdAt?: string;
  readonly attempts?: number;
  readonly nextAttemptAt?: number;
  readonly lastError?: StoredOutboxItem['lastError'];
}

export function makeOutboxItem(
  overrides: OutboxItemOverrides = {},
): StoredOutboxItem {
  outboxCounter += 1;
  const id =
    overrides.id ??
    `00000000-0000-4000-8000-${String(outboxCounter).padStart(12, '0')}`;
  const sentAt = overrides.sentAt ?? '2026-12-11T09:00:00.000Z';
  const channelId = overrides.channelId ?? 1;
  const senderId = overrides.senderId ?? 1;
  const media = overrides.media ?? null;
  const envelope =
    media !== null
      ? buildMediaEnvelope({
          channelId,
          senderId,
          media,
          ...(overrides.text === undefined || overrides.text.length === 0
            ? {}
            : { text: overrides.text }),
          id,
          sentAt,
        })
      : buildTextEnvelope({
          channelId,
          senderId,
          text: overrides.text ?? 'hello',
          id,
          sentAt,
        });

  return {
    id,
    channelId: envelope.channelId,
    envelope,
    attempts: overrides.attempts ?? 0,
    nextAttemptAt: overrides.nextAttemptAt ?? 0,
    createdAt: overrides.createdAt ?? sentAt,
    ...(overrides.lastError === undefined
      ? {}
      : { lastError: overrides.lastError }),
  };
}

export function makeOutboxState(
  overrides: Partial<OutboxState> = {},
): OutboxState {
  return {
    items: [],
    sending: false,
    needsUnlock: false,
    lastError: null,
    ...overrides,
  };
}
