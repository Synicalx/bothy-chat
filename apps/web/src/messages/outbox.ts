// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MessageEnvelope } from '@bothy/shared/envelope';
import { parseEnvelope } from '@bothy/shared/envelope';

import {
  openBothyDb,
  type OutboxError,
  type StoredOutboxItem,
} from '../db/idb';

/**
 * The local plaintext outbox from the Data Model.
 *
 * A row is `{ id, channelId, envelope, attempts, nextAttemptAt, createdAt,
 * lastError }`. It stores the plaintext envelope only; ciphertext is produced
 * at send time so a key rotation mid-queue re-encrypts instead of failing.
 *
 * Reads are defensive: a malformed or stale row is skipped, and a local read
 * failure yields an empty result rather than throwing into the send loop. Writes
 * do throw, because a caller that cannot persist an item must know.
 */

const OUTBOX_ERRORS: readonly OutboxError[] = [
  'network',
  'unauthorized',
  'channel_archived',
  'key_rotation_required',
  'other',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSafePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isSafeNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isOutboxError(value: unknown): value is OutboxError {
  return (
    typeof value === 'string' &&
    (OUTBOX_ERRORS as readonly string[]).includes(value)
  );
}

function toStoredOutboxItem(value: unknown): StoredOutboxItem | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.id !== 'string' ||
    !isSafePositive(value.channelId) ||
    !isSafeNonNegative(value.attempts) ||
    !isSafeNonNegative(value.nextAttemptAt)
  ) {
    return null;
  }

  let envelope: MessageEnvelope;
  try {
    envelope = parseEnvelope(value.envelope);
  } catch {
    return null;
  }

  // The store key and the channel must agree with the envelope, so a corrupted
  // row can never be sent as a different message or channel.
  if (envelope.id !== value.id || envelope.channelId !== value.channelId) {
    return null;
  }

  if (value.createdAt !== undefined && typeof value.createdAt !== 'string') {
    return null;
  }
  if (value.lastError !== undefined && !isOutboxError(value.lastError)) {
    return null;
  }

  return {
    id: value.id,
    channelId: value.channelId,
    envelope,
    attempts: value.attempts,
    nextAttemptAt: value.nextAttemptAt,
    ...(value.createdAt === undefined ? {} : { createdAt: value.createdAt }),
    ...(value.lastError === undefined ? {} : { lastError: value.lastError }),
  };
}

function createdAtOf(item: StoredOutboxItem): string {
  return item.createdAt ?? item.envelope.sentAt;
}

function compareOutbox(
  left: StoredOutboxItem,
  right: StoredOutboxItem,
): number {
  const leftCreated = createdAtOf(left);
  const rightCreated = createdAtOf(right);
  if (leftCreated !== rightCreated) {
    return leftCreated < rightCreated ? -1 : 1;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? -1 : 1;
}

/**
 * Adds (or replaces) one row. `createdAt` defaults to the envelope `sentAt`,
 * `attempts` starts at 0, and `nextAttemptAt` is 0 so the row is due now.
 */
export async function addOutboxItem(input: {
  readonly envelope: MessageEnvelope;
}): Promise<StoredOutboxItem> {
  let envelope: MessageEnvelope;
  try {
    envelope = parseEnvelope(input.envelope);
  } catch {
    throw new TypeError('Invalid outbox envelope');
  }

  const item: StoredOutboxItem = {
    id: envelope.id,
    channelId: envelope.channelId,
    envelope,
    attempts: 0,
    nextAttemptAt: 0,
    createdAt: envelope.sentAt,
  };

  const database = await openBothyDb();
  try {
    await database.put('outbox', item);
  } finally {
    database.close();
  }

  return item;
}

/** Every valid row, oldest first by `createdAt` then `id`. */
export async function listOutboxItems(): Promise<StoredOutboxItem[]> {
  try {
    const database = await openBothyDb();
    try {
      const rows = await database.getAll('outbox');
      return rows
        .map(toStoredOutboxItem)
        .filter((row): row is StoredOutboxItem => row !== null)
        .sort(compareOutbox);
    } finally {
      database.close();
    }
  } catch {
    // A local read failure must not crash the app or the send loop.
    return [];
  }
}

export async function getOutboxItem(id: string): Promise<StoredOutboxItem | null> {
  if (typeof id !== 'string' || id.length === 0) {
    return null;
  }

  try {
    const database = await openBothyDb();
    try {
      return toStoredOutboxItem(await database.get('outbox', id));
    } finally {
      database.close();
    }
  } catch {
    return null;
  }
}

export async function removeOutboxItem(id: string): Promise<void> {
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('Invalid outbox id');
  }

  const database = await openBothyDb();
  try {
    await database.delete('outbox', id);
  } finally {
    database.close();
  }
}

/**
 * Updates the retry bookkeeping after a failed attempt. Omit `lastError` to
 * clear it, which is what a manual retry does.
 */
export async function updateOutboxAttempt(
  id: string,
  attempts: number,
  nextAttemptAt: number,
  lastError?: OutboxError,
): Promise<void> {
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('Invalid outbox id');
  }
  if (!isSafeNonNegative(attempts)) {
    throw new RangeError('Invalid attempts');
  }
  if (!isSafeNonNegative(nextAttemptAt)) {
    throw new RangeError('Invalid next attempt time');
  }
  if (lastError !== undefined && !isOutboxError(lastError)) {
    throw new TypeError('Invalid outbox error');
  }

  const database = await openBothyDb();
  try {
    const current = toStoredOutboxItem(await database.get('outbox', id));
    if (current === null) {
      return;
    }

    const base: StoredOutboxItem = {
      id: current.id,
      channelId: current.channelId,
      envelope: current.envelope,
      attempts,
      nextAttemptAt,
      ...(current.createdAt === undefined
        ? {}
        : { createdAt: current.createdAt }),
    };
    const updated: StoredOutboxItem =
      lastError === undefined ? base : { ...base, lastError };
    await database.put('outbox', updated);
  } finally {
    database.close();
  }
}

export async function listOutboxForChannel(
  channelId: number,
): Promise<StoredOutboxItem[]> {
  if (!isSafePositive(channelId)) {
    return [];
  }

  const items = await listOutboxItems();
  return items.filter((item) => item.channelId === channelId);
}
