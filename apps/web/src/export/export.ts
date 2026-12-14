// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { EnvelopeMedia } from '@bothy/shared/envelope';
import { bytesToBase64 } from '@bothy/shared/crypto';

import {
  openBothyDb,
  type StoredChannel,
  type StoredMember,
  type StoredMessage,
  type StoredReadState,
} from '../db/idb';

/**
 * A plaintext, local-only snapshot of this device's chat cache.
 *
 * The export deliberately reads only the user-facing stores: messages,
 * channels, members, read state, and the decrypted media cache. It never reads
 * `meta` (cached server keys and cursors) or `outbox` (plaintext envelopes that
 * have not been sent yet), so key material and queued messages cannot leak into
 * the file. The result is not encrypted; the UI must say so before downloading.
 */

export const EXPORT_SCHEMA_VERSION = 1;

export interface ExportedMedia {
  readonly id: string;
  readonly mime: string;
  readonly dataBase64: string;
}

export interface ExportedThumb {
  readonly id: string;
  readonly mime: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
}

/** Media metadata without the per-file key that decrypts server ciphertext. */
export interface ExportedMediaInfo {
  readonly id: string;
  readonly mime: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly thumb: ExportedThumb | null;
}

export interface ExportedMessage extends Omit<StoredMessage, 'media'> {
  readonly media: ExportedMediaInfo | null;
}

export interface LocalExport {
  readonly schemaVersion: number;
  readonly exportedAt: string;
  readonly serverName: string;
  readonly username: string;
  readonly channels: readonly StoredChannel[];
  readonly members: readonly StoredMember[];
  readonly messages: readonly ExportedMessage[];
  readonly readState: readonly StoredReadState[];
  readonly media: readonly ExportedMedia[];
}

export interface BuildLocalExportInput {
  readonly serverName: string;
  readonly username: string;
  /** Injectable clock so the document is deterministic in tests. */
  readonly now?: Date;
}

function compareChannels(left: StoredChannel, right: StoredChannel): number {
  if (left.position !== right.position) {
    return left.position - right.position;
  }
  return left.id - right.id;
}

function compareMembers(left: StoredMember, right: StoredMember): number {
  return left.username.localeCompare(right.username) || left.id - right.id;
}

function compareMessages(left: ExportedMessage, right: ExportedMessage): number {
  return left.seq - right.seq;
}

function compareReadState(
  left: StoredReadState,
  right: StoredReadState,
): number {
  return left.channelId - right.channelId;
}

function compareMedia(left: ExportedMedia, right: ExportedMedia): number {
  return left.id.localeCompare(right.id);
}

/**
 * The media key decrypts the server's ciphertext, so it is key material and
 * must not be written to a plaintext file. The decrypted blob is exported
 * separately; ids, MIME types, and dimensions remain useful for reading it.
 */
function stripMediaKey(media: EnvelopeMedia): ExportedMediaInfo {
  const thumb = media.thumb;
  return {
    id: media.id,
    mime: media.mime,
    bytes: media.bytes,
    width: media.width,
    height: media.height,
    thumb:
      thumb === undefined || thumb === null
        ? null
        : {
            id: thumb.id,
            mime: thumb.mime,
            bytes: thumb.bytes,
            width: thumb.width,
            height: thumb.height,
          },
  };
}

function toExportedMessage(message: StoredMessage): ExportedMessage {
  return {
    ...message,
    media: message.media === null ? null : stripMediaKey(message.media),
  };
}

async function encodeMediaBlob(
  id: string,
  blob: Blob,
): Promise<ExportedMedia> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return {
    id,
    mime: blob.type.length > 0 ? blob.type : 'application/octet-stream',
    dataBase64: bytesToBase64(bytes),
  };
}

/** Builds the export document from IndexedDB. React-free and testable. */
export async function buildLocalExport(
  input: BuildLocalExportInput,
): Promise<LocalExport> {
  const database = await openBothyDb();
  try {
    const [messages, channels, members, readState, mediaRows] =
      await Promise.all([
        database.getAll('messages'),
        database.getAll('channels'),
        database.getAll('members'),
        database.getAll('read_state'),
        database.getAll('media'),
      ]);

    const media = await Promise.all(
      mediaRows.map((row) => encodeMediaBlob(row.id, row.blob)),
    );

    return {
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: (input.now ?? new Date()).toISOString(),
      serverName: input.serverName,
      username: input.username,
      channels: [...channels].sort(compareChannels),
      members: [...members].sort(compareMembers),
      messages: messages.map(toExportedMessage).sort(compareMessages),
      readState: [...readState].sort(compareReadState),
      media: media.sort(compareMedia),
    };
  } finally {
    database.close();
  }
}

/** `bothy-export-YYYY-MM-DD.json`, derived from the export timestamp. */
export function exportFilename(exportedAt: string): string {
  const parsed = new Date(exportedAt);
  const iso = Number.isNaN(parsed.getTime())
    ? new Date().toISOString()
    : parsed.toISOString();
  return `bothy-export-${iso.slice(0, 10)}.json`;
}

export interface ObjectUrlApi {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

/**
 * Serializes the document and hands it to the browser as a download. The
 * object URL is revoked whether the click succeeds or throws. Tests inject the
 * URL API so no real browser resource is created.
 */
export function downloadLocalExport(
  exportDocument: LocalExport,
  urlApi: ObjectUrlApi = URL,
): void {
  const blob = new Blob([JSON.stringify(exportDocument)], {
    type: 'application/json',
  });
  const url = urlApi.createObjectURL(blob);

  try {
    const anchor = window.document.createElement('a');
    anchor.href = url;
    anchor.download = exportFilename(exportDocument.exportedAt);
    anchor.style.display = 'none';
    window.document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
  } finally {
    urlApi.revokeObjectURL(url);
  }
}
