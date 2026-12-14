// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SyncMessage } from '@bothy/shared';
import {
  base64ToBytes,
  decryptBlob,
} from '@bothy/shared/crypto';
import { parseEnvelope } from '@bothy/shared/envelope';

import type { StoredMessage } from '../db/idb';

/**
 * Turns one encrypted sync row into a local plaintext message.
 *
 * Ciphertext is base64 of the `0x01` symmetric blob. Decryption uses only the
 * shared crypto module and envelope parser; this file never touches a primitive
 * directly. A row this device cannot open still becomes a placeholder so the
 * timeline can say "unable to decrypt" instead of dropping history.
 *
 * A decrypted envelope whose channel or sender does not match its row is
 * dropped (`null`): the server's row is the source of truth for both.
 */
export async function decryptSyncMessage(
  row: SyncMessage,
  serverKey: Uint8Array | null,
): Promise<StoredMessage | null> {
  if (serverKey === null) {
    return placeholder(row);
  }

  try {
    const blob = base64ToBytes(row.ciphertext);
    if (blob === null) {
      return placeholder(row);
    }

    const plaintext = await decryptBlob(serverKey, blob);
    const envelope = parseEnvelope(
      JSON.parse(new TextDecoder().decode(plaintext)) as unknown,
    );

    if (
      envelope.channelId !== row.channelId ||
      envelope.senderId !== row.senderId
    ) {
      return null;
    }

    return {
      seq: row.seq,
      id: row.id,
      channelId: row.channelId,
      senderId: row.senderId,
      keyVersion: row.keyVersion,
      sentAt: envelope.sentAt,
      kind: envelope.kind,
      text: envelope.text ?? null,
      media: envelope.media ?? null,
      gif: envelope.gif ?? null,
      status: 'sent',
    };
  } catch {
    // Missing key, bad tag, bad base64, or malformed JSON all land here. Never
    // log the row, ciphertext, key, or any partial plaintext.
    return placeholder(row);
  }
}

function placeholder(row: SyncMessage): StoredMessage {
  return {
    seq: row.seq,
    id: row.id,
    channelId: row.channelId,
    senderId: row.senderId,
    keyVersion: row.keyVersion,
    sentAt: row.createdAt,
    kind: 'text',
    text: '',
    media: null,
    gif: null,
    status: 'sent',
    decryptFailed: true,
  };
}
