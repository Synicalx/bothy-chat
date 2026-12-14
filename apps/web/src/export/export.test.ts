// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { Blob as NodeBlob } from 'node:buffer';
import type { MessageEnvelope } from '@bothy/shared/envelope';
import { bytesToBase64 } from '@bothy/shared/crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openBothyDb, BOTHY_DB_NAME, type StoredMessage } from '../db/idb';
import {
  buildLocalExport,
  downloadLocalExport,
  exportFilename,
  type LocalExport,
} from './export';

const EXPORTED_AT = '2026-12-11T10:20:30.000Z';
const MEDIA_KEY = bytesToBase64(new Uint8Array(32).fill(0x43));

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(BOTHY_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('deleteDatabase was blocked'));
  });
}

function message(seq: number, text: string): StoredMessage {
  return {
    seq,
    id: `00000000-0000-4000-8000-00000000000${seq}`,
    channelId: 1,
    senderId: 2,
    keyVersion: 1,
    sentAt: '2026-12-11T09:00:00.000Z',
    kind: 'text',
    text,
    media: null,
    gif: null,
    status: 'sent',
  };
}

async function seedDatabase(): Promise<void> {
  const database = await openBothyDb();
  try {
    await database.put('channels', {
      id: 1,
      name: 'general',
      topic: 'Hello',
      position: 0,
      archivedAt: null,
    });
    await database.put('channels', {
      id: 2,
      name: 'random',
      topic: null,
      position: 1,
      archivedAt: null,
    });
    await database.put('members', {
      id: 2,
      username: 'alex',
      role: 'admin',
      avatarMediaId: null,
      status: 'active',
    });
    await database.put('members', {
      id: 3,
      username: 'sam',
      role: 'member',
      avatarMediaId: null,
      status: 'active',
    });
    await database.put('messages', message(2, 'second'));
    await database.put('messages', message(1, 'first'));
    await database.put('messages', {
      seq: 3,
      id: '00000000-0000-4000-8000-000000000003',
      channelId: 1,
      senderId: 2,
      keyVersion: 1,
      sentAt: '2026-12-11T09:00:00.000Z',
      kind: 'media',
      text: null,
      media: {
        id: 'media-1',
        key: MEDIA_KEY,
        mime: 'image/png',
        bytes: 4,
        width: 1,
        height: 1,
        thumb: null,
      },
      gif: null,
      status: 'sent',
    });
    await database.put('read_state', { channelId: 1, lastReadSeq: 3 });
    await database.put('media', {
      id: 'media-1',
      blob: new Blob([new Uint8Array([0x00, 0x01, 0x02, 0xff])], {
        type: 'image/png',
      }),
    });

    // These stores must never appear in an export.
    const envelope: MessageEnvelope = {
      v: 1,
      id: '00000000-0000-4000-8000-000000000099',
      channelId: 1,
      senderId: 2,
      sentAt: '2026-12-11T09:30:00.000Z',
      kind: 'text',
      text: 'OUTBOX-SECRET',
    };
    await database.put('outbox', {
      id: envelope.id,
      channelId: envelope.channelId,
      envelope,
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: envelope.sentAt,
    });

    const secretBytes = new Uint8Array(32).fill(0x42);
    await database.put('meta', {
      key: 'serverKey:1',
      value: bytesToBase64(secretBytes),
    });
    await database.put('meta', { key: 'keyVersion', value: '1' });
    await database.put('meta', { key: 'accountId', value: '2' });
    await database.put('meta', { key: 'lastSeq', value: '2' });
  } finally {
    database.close();
  }
}

beforeEach(async () => {
  // fake-indexeddb uses Node's structuredClone, which does not understand
  // jsdom's Blob. Node's Blob keeps `arrayBuffer()` available in tests.
  vi.stubGlobal('Blob', NodeBlob);
  await deleteDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildLocalExport', () => {
  it('includes messages, channels, members, read state, and base64 media', async () => {
    await seedDatabase();

    const result = await buildLocalExport({
      serverName: 'Example Chat',
      username: 'alex',
      now: new Date(EXPORTED_AT),
    });

    expect(result.schemaVersion).toBe(1);
    expect(result.exportedAt).toBe(EXPORTED_AT);
    expect(result.serverName).toBe('Example Chat');
    expect(result.username).toBe('alex');
    expect(result.channels.map((channel) => channel.name)).toEqual([
      'general',
      'random',
    ]);
    expect(result.members.map((member) => member.username)).toEqual([
      'alex',
      'sam',
    ]);
    expect(result.messages.map((row) => row.text)).toEqual([
      'first',
      'second',
      null,
    ]);
    expect(result.messages[2]?.media).toEqual({
      id: 'media-1',
      mime: 'image/png',
      bytes: 4,
      width: 1,
      height: 1,
      thumb: null,
    });
    expect(result.readState).toEqual([{ channelId: 1, lastReadSeq: 3 }]);
    expect(result.media).toEqual([
      { id: 'media-1', mime: 'image/png', dataBase64: 'AAEC/w==' },
    ]);
  });

  it('never includes cached keys, cursors, or the plaintext outbox', async () => {
    await seedDatabase();

    const result = await buildLocalExport({
      serverName: 'Example Chat',
      username: 'alex',
      now: new Date(EXPORTED_AT),
    });
    const serialized = JSON.stringify(result);

    expect(Object.keys(result).sort()).toEqual([
      'channels',
      'exportedAt',
      'media',
      'members',
      'messages',
      'readState',
      'schemaVersion',
      'serverName',
      'username',
    ]);
    expect(serialized).not.toContain('serverKey');
    expect(serialized).not.toContain('accountId');
    expect(serialized).not.toContain('lastSeq');
    expect(serialized).not.toContain('QkJC');
    expect(serialized).not.toContain(MEDIA_KEY);
    expect(serialized).not.toContain('OUTBOX-SECRET');
    expect(serialized).not.toContain('outbox');
  });

  it('returns empty collections for a fresh device', async () => {
    const result = await buildLocalExport({
      serverName: 'Example Chat',
      username: 'alex',
      now: new Date(EXPORTED_AT),
    });

    expect(result.messages).toEqual([]);
    expect(result.channels).toEqual([]);
    expect(result.members).toEqual([]);
    expect(result.readState).toEqual([]);
    expect(result.media).toEqual([]);
  });
});

function minimalExport(): LocalExport {
  return {
    schemaVersion: 1,
    exportedAt: EXPORTED_AT,
    serverName: 'Example Chat',
    username: 'alex',
    channels: [],
    members: [],
    messages: [],
    readState: [],
    media: [],
  };
}

describe('downloadLocalExport', () => {
  it('creates and revokes an object URL and clicks a named download link', () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:bothy-export');
    const revokeObjectURL = vi.fn((_url: string) => undefined);
    const clicked: { anchor: HTMLAnchorElement | null } = { anchor: null };
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.anchor = this;
      },
    );

    downloadLocalExport(minimalExport(), {
      createObjectURL,
      revokeObjectURL,
    });

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.type).toBe('application/json');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:bothy-export');
    expect(clicked.anchor?.href).toBe('blob:bothy-export');
    expect(clicked.anchor?.download).toBe('bothy-export-2026-12-11.json');
    expect(document.querySelector('a')).toBeNull();
  });

  it('revokes the URL even when the click throws', () => {
    const revokeObjectURL = vi.fn((_url: string) => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('download blocked');
    });

    expect(() =>
      downloadLocalExport(minimalExport(), {
        createObjectURL: () => 'blob:bothy-export',
        revokeObjectURL,
      }),
    ).toThrow('download blocked');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:bothy-export');
    expect(document.querySelector('a')).toBeNull();
  });

  it('uses a date-only safe filename', () => {
    expect(exportFilename(EXPORTED_AT)).toBe('bothy-export-2026-12-11.json');
  });
});
