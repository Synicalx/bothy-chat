// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  EnvelopeGif,
  EnvelopeKind,
  EnvelopeMedia,
  MessageEnvelope,
} from '@bothy/shared/envelope';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/**
 * The client IndexedDB schema from the Data Model. Database `bothy`, version 1.
 *
 * Everything here is local-only. Messages, outbox entries, and media carry
 * plaintext that never leaves the device except as ciphertext.
 */

export const BOTHY_DB_NAME = 'bothy';
export const BOTHY_DB_VERSION = 1;

export type MessageStatus = 'sent' | 'pending';
export type MemberRole = 'admin' | 'member';
export type MemberStatus = 'active' | 'disabled';

/**
 * Why the last send attempt failed, per outbox row. `network` and `other` are
 * retryable with backoff; `channel_archived` is terminal until a manual retry;
 * `unauthorized` and `key_rotation_required` are surfaced to the UI.
 */
export type OutboxError =
  | 'network'
  | 'unauthorized'
  | 'channel_archived'
  | 'key_rotation_required'
  | 'other';

export interface StoredMessage {
  readonly seq: number;
  readonly id: string;
  readonly channelId: number;
  readonly senderId: number;
  readonly keyVersion: number;
  readonly sentAt: string;
  readonly kind: EnvelopeKind;
  readonly text: string | null;
  readonly media: EnvelopeMedia | null;
  /** Provider-hosted GIF metadata; never encrypted or stored on R2. */
  readonly gif: EnvelopeGif | null;
  readonly status: MessageStatus;
  /**
   * Set when the row could not be opened with a locally held server key (or
   * the key version is missing). The message still renders, as an honest
   * "unable to decrypt" placeholder, rather than being dropped.
   */
  readonly decryptFailed?: boolean;
}

export interface StoredChannel {
  readonly id: number;
  readonly name: string;
  readonly topic: string | null;
  readonly position: number;
  readonly archivedAt: string | null;
}

export interface StoredMember {
  readonly id: number;
  readonly username: string;
  readonly role: MemberRole;
  readonly avatarMediaId: string | null;
  readonly status: MemberStatus;
}

export interface StoredOutboxItem {
  readonly id: string;
  readonly channelId: number;
  /** Plaintext envelope. Encrypted at send time so rotation can re-encrypt it. */
  readonly envelope: MessageEnvelope;
  readonly attempts: number;
  /** Epoch milliseconds. */
  readonly nextAttemptAt: number;
  /** ISO 8601. Defaults to the envelope's `sentAt`. */
  readonly createdAt?: string;
  readonly lastError?: OutboxError;
}

export interface StoredMedia {
  readonly id: string;
  readonly blob: Blob;
}

export interface StoredReadState {
  readonly channelId: number;
  readonly lastReadSeq: number;
}

export interface MetaEntry {
  readonly key: string;
  readonly value: string;
}

export interface BothyDb extends DBSchema {
  messages: {
    key: number;
    value: StoredMessage;
    indexes: {
      byId: string;
      byChannel: [number, number];
    };
  };
  channels: {
    key: number;
    value: StoredChannel;
  };
  members: {
    key: number;
    value: StoredMember;
  };
  outbox: {
    key: string;
    value: StoredOutboxItem;
  };
  media: {
    key: string;
    value: StoredMedia;
  };
  read_state: {
    key: number;
    value: StoredReadState;
  };
  meta: {
    key: string;
    value: MetaEntry;
  };
}

export function openBothyDb(): Promise<IDBPDatabase<BothyDb>> {
  return openDB<BothyDb>(BOTHY_DB_NAME, BOTHY_DB_VERSION, {
    upgrade(database) {
      if (!database.objectStoreNames.contains('messages')) {
        const messages = database.createObjectStore('messages', { keyPath: 'seq' });
        messages.createIndex('byId', 'id');
        messages.createIndex('byChannel', ['channelId', 'seq']);
      }
      if (!database.objectStoreNames.contains('channels')) {
        database.createObjectStore('channels', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('members')) {
        database.createObjectStore('members', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('outbox')) {
        database.createObjectStore('outbox', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('media')) {
        database.createObjectStore('media', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('read_state')) {
        database.createObjectStore('read_state', { keyPath: 'channelId' });
      }
      if (!database.objectStoreNames.contains('meta')) {
        database.createObjectStore('meta', { keyPath: 'key' });
      }
    },
  });
}
