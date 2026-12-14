// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { BOTHY_DB_NAME, openBothyDb, type StoredOutboxItem } from '../db/idb';
import { buildTextEnvelope } from './build';
import {
  addOutboxItem,
  getOutboxItem,
  listOutboxForChannel,
  listOutboxItems,
  removeOutboxItem,
  updateOutboxAttempt,
} from './outbox';

const SENT_AT = '2026-12-11T09:00:00.000Z';

function idFor(value: number): string {
  return `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

function envelope(
  sequence: number,
  channelId = 2,
  sentAt = SENT_AT,
): ReturnType<typeof buildTextEnvelope> {
  return buildTextEnvelope({
    channelId,
    senderId: 1,
    text: `message ${sequence}`,
    id: idFor(sequence),
    sentAt,
  });
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

beforeEach(async () => {
  await deleteDatabase();
});

describe('outbox store', () => {
  it('stores the plaintext envelope, never ciphertext', async () => {
    const item = await addOutboxItem({ envelope: envelope(1) });

    expect(item).toEqual({
      id: idFor(1),
      channelId: 2,
      envelope: envelope(1),
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: SENT_AT,
    });
    expect(item.envelope.text).toBe('message 1');
    expect('ciphertext' in item).toBe(false);

    const raw = await getOutboxItem(idFor(1));
    expect(raw?.envelope.text).toBe('message 1');
    expect(raw === null ? {} : 'ciphertext' in raw).toBe(false);

    const database = await openBothyDb();
    try {
      const stored = await database.get('outbox', idFor(1));
      expect((stored as unknown as Record<string, unknown>).ciphertext).toBe(
        undefined,
      );
    } finally {
      database.close();
    }
  });

  it('defaults createdAt to the envelope sentAt and is due immediately', async () => {
    const item = await addOutboxItem({ envelope: envelope(1) });

    expect(item.createdAt).toBe(SENT_AT);
    expect(item.attempts).toBe(0);
    expect(item.nextAttemptAt).toBe(0);
    expect(item.lastError).toBeUndefined();
  });

  it('lists rows oldest first by createdAt, then id', async () => {
    await addOutboxItem({ envelope: envelope(3, 2, '2026-12-11T09:03:00.000Z') });
    await addOutboxItem({ envelope: envelope(1, 2, '2026-12-11T09:01:00.000Z') });
    await addOutboxItem({ envelope: envelope(2, 2, '2026-12-11T09:02:00.000Z') });

    const items = await listOutboxItems();
    expect(items.map((item) => item.id)).toEqual([
      idFor(1),
      idFor(2),
      idFor(3),
    ]);
  });

  it('updates attempts, next attempt time, and the error', async () => {
    await addOutboxItem({ envelope: envelope(1) });

    await updateOutboxAttempt(idFor(1), 2, 1234, 'network');

    const item = await getOutboxItem(idFor(1));
    expect(item).toMatchObject({
      attempts: 2,
      nextAttemptAt: 1234,
      lastError: 'network',
    });

    // Omitting the error clears it, which is what a manual retry does.
    await updateOutboxAttempt(idFor(1), 2, 0);
    expect(await getOutboxItem(idFor(1))).toMatchObject({
      attempts: 2,
      nextAttemptAt: 0,
    });
    expect(
      (await getOutboxItem(idFor(1)))?.lastError,
    ).toBeUndefined();
  });

  it('filters by channel', async () => {
    await addOutboxItem({ envelope: envelope(1, 2) });
    await addOutboxItem({ envelope: envelope(2, 3) });
    await addOutboxItem({ envelope: envelope(3, 2) });

    const general = await listOutboxForChannel(2);
    expect(general.map((item) => item.id)).toEqual([idFor(1), idFor(3)]);
    await expect(listOutboxForChannel(99)).resolves.toEqual([]);
    await expect(listOutboxForChannel(0)).resolves.toEqual([]);
  });

  it('removes one row and leaves the rest', async () => {
    await addOutboxItem({ envelope: envelope(1) });
    await addOutboxItem({ envelope: envelope(2) });

    await removeOutboxItem(idFor(1));

    await expect(getOutboxItem(idFor(1))).resolves.toBeNull();
    await expect(listOutboxItems()).resolves.toHaveLength(1);
  });

  it('skips a malformed row instead of returning it', async () => {
    await addOutboxItem({ envelope: envelope(1) });

    const database = await openBothyDb();
    try {
      await database.put('outbox', {
        id: 'broken',
        channelId: 2,
        envelope: { text: 'no shape' },
        attempts: 0,
        nextAttemptAt: 0,
      } as unknown as StoredOutboxItem);
      // A row whose key disagrees with its envelope must also be skipped.
      await database.put('outbox', {
        id: idFor(9),
        channelId: 2,
        envelope: envelope(8),
        attempts: 0,
        nextAttemptAt: 0,
      } as unknown as StoredOutboxItem);
    } finally {
      database.close();
    }

    const items = await listOutboxItems();
    expect(items.map((item) => item.id)).toEqual([idFor(1)]);
    await expect(getOutboxItem('broken')).resolves.toBeNull();
  });

  it('rejects invalid writes', async () => {
    await expect(
      addOutboxItem({ envelope: { text: 'nope' } as never }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(updateOutboxAttempt('', 1, 0)).rejects.toBeInstanceOf(TypeError);
    await expect(removeOutboxItem('')).rejects.toBeInstanceOf(TypeError);
    await expect(updateOutboxAttempt(idFor(1), -1, 0)).rejects.toBeInstanceOf(
      RangeError,
    );
  });
});
