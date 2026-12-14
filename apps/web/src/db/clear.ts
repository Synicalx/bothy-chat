// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { openBothyDb } from './idb';

/**
 * Every local store. Clearing them removes messages, channels, members, the
 * plaintext outbox, decrypted media, read state, and the `meta` entries that
 * hold cached server keys and cursors. The database schema itself stays in
 * place, and the PWA's static app-shell precache is untouched.
 */
export const BOTHY_STORE_NAMES = [
  'messages',
  'channels',
  'members',
  'outbox',
  'media',
  'read_state',
  'meta',
] as const;

export type BothyStoreName = (typeof BOTHY_STORE_NAMES)[number];

/**
 * Empties every IndexedDB object store. This is local-only: it never contacts
 * the server and never deletes the account. Callers should log out afterwards.
 */
export async function clearLocalData(): Promise<void> {
  const database = await openBothyDb();
  try {
    const transaction = database.transaction(
      [...BOTHY_STORE_NAMES],
      'readwrite',
    );
    await Promise.all(
      BOTHY_STORE_NAMES.map((name) => transaction.objectStore(name).clear()),
    );
    await transaction.done;
  } finally {
    database.close();
  }
}
