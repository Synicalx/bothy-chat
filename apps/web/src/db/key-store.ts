// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { base64ToBytes, bytesToBase64 } from '@bothy/shared/crypto';

import type { CachedServerKey, KeyCache } from '../keys/types';
import { openBothyDb } from './idb';

/**
 * Server key cache on the `meta` store. Master, authKey, wrappingKey, and the
 * private bundle are never persisted here. Only opened server keys, as base64,
 * plus the held-version marker and the account id.
 */

const SERVER_KEY_PREFIX = 'serverKey:';
const KEY_VERSION_META_KEY = 'keyVersion';
const ACCOUNT_ID_META_KEY = 'accountId';
const SERVER_KEY_BYTES = 32;

function serverKeyMetaKey(version: number): string {
  return `${SERVER_KEY_PREFIX}${version}`;
}

function requireKeyVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError('Invalid server key version');
  }
}

function requireKeyBytes(key: Uint8Array): void {
  if (key.length !== SERVER_KEY_BYTES) {
    throw new RangeError('Invalid server key length');
  }
}

export async function getCachedServerKey(version: number): Promise<Uint8Array | null> {
  requireKeyVersion(version);

  const database = await openBothyDb();
  try {
    const entry = await database.get('meta', serverKeyMetaKey(version));
    if (entry === undefined) {
      return null;
    }
    return base64ToBytes(entry.value);
  } finally {
    database.close();
  }
}

export async function setCachedServerKey(
  version: number,
  key: Uint8Array,
): Promise<void> {
  requireKeyVersion(version);
  requireKeyBytes(key);

  const database = await openBothyDb();
  try {
    await database.put('meta', {
      key: serverKeyMetaKey(version),
      value: bytesToBase64(key),
    });
  } finally {
    database.close();
  }
}

export async function listCachedServerKeys(): Promise<CachedServerKey[]> {
  const database = await openBothyDb();
  try {
    const entries = await database.getAll('meta');
    const keys: CachedServerKey[] = [];

    for (const entry of entries) {
      if (!entry.key.startsWith(SERVER_KEY_PREFIX)) {
        continue;
      }

      const version = Number(entry.key.slice(SERVER_KEY_PREFIX.length));
      if (!Number.isSafeInteger(version) || version < 1) {
        continue;
      }

      const key = base64ToBytes(entry.value);
      if (key === null || key.length !== SERVER_KEY_BYTES) {
        continue;
      }

      keys.push({ version, key });
    }

    keys.sort((left, right) => left.version - right.version);
    return keys;
  } finally {
    database.close();
  }
}

export async function getCachedKeyVersion(): Promise<number | null> {
  const database = await openBothyDb();
  try {
    const entry = await database.get('meta', KEY_VERSION_META_KEY);
    if (entry === undefined) {
      return null;
    }

    const version = Number(entry.value);
    return Number.isSafeInteger(version) && version >= 1 ? version : null;
  } finally {
    database.close();
  }
}

export async function setCachedKeyVersion(version: number): Promise<void> {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError('Invalid key version');
  }

  const database = await openBothyDb();
  try {
    await database.put('meta', { key: KEY_VERSION_META_KEY, value: String(version) });
  } finally {
    database.close();
  }
}

export async function getCachedAccountId(): Promise<number | null> {
  const database = await openBothyDb();
  try {
    const entry = await database.get('meta', ACCOUNT_ID_META_KEY);
    if (entry === undefined) {
      return null;
    }

    const id = Number(entry.value);
    return Number.isSafeInteger(id) && id >= 1 ? id : null;
  } finally {
    database.close();
  }
}

export async function setCachedAccountId(id: number): Promise<void> {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new RangeError('Invalid account id');
  }

  const database = await openBothyDb();
  try {
    await database.put('meta', { key: ACCOUNT_ID_META_KEY, value: String(id) });
  } finally {
    database.close();
  }
}

/** Removes `serverKey:*` and `keyVersion`; leaves accountId and messages. */
export async function clearKeyCache(): Promise<void> {
  const database = await openBothyDb();
  try {
    const transaction = database.transaction('meta', 'readwrite');
    const store = transaction.objectStore('meta');
    const keys = await store.getAllKeys();

    await Promise.all([
      store.delete(KEY_VERSION_META_KEY),
      ...keys
        .filter((key) => key.startsWith(SERVER_KEY_PREFIX))
        .map((key) => store.delete(key)),
    ]);
    await transaction.done;
  } finally {
    database.close();
  }
}

/** The IndexedDB-backed cache, shaped for injection into the key service. */
export const idbKeyStore: KeyCache = {
  getCachedServerKey,
  setCachedServerKey,
  listCachedServerKeys,
  getCachedKeyVersion,
  setCachedKeyVersion,
  getCachedAccountId,
  setCachedAccountId,
  clearKeyCache,
};

/**
 * In-memory cache for tests and for an isolated service instance. Not used by
 * the app; IndexedDB is the production cache. Values are copied on write and
 * read so callers cannot mutate stored bytes.
 */
export function createMemoryKeyStore(): KeyCache {
  const serverKeys = new Map<number, Uint8Array>();
  let keyVersion: number | null = null;
  let accountId: number | null = null;

  return {
    async getCachedServerKey(version: number): Promise<Uint8Array | null> {
      const key = serverKeys.get(version);
      return key === undefined ? null : new Uint8Array(key);
    },
    async setCachedServerKey(version: number, key: Uint8Array): Promise<void> {
      requireKeyVersion(version);
      requireKeyBytes(key);
      serverKeys.set(version, new Uint8Array(key));
    },
    async listCachedServerKeys(): Promise<CachedServerKey[]> {
      return [...serverKeys.entries()]
        .sort(([left], [right]) => left - right)
        .map(([version, key]) => ({ version, key: new Uint8Array(key) }));
    },
    async getCachedKeyVersion(): Promise<number | null> {
      return keyVersion;
    },
    async setCachedKeyVersion(version: number): Promise<void> {
      if (!Number.isSafeInteger(version) || version < 1) {
        throw new RangeError('Invalid key version');
      }
      keyVersion = version;
    },
    async getCachedAccountId(): Promise<number | null> {
      return accountId;
    },
    async setCachedAccountId(id: number): Promise<void> {
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new RangeError('Invalid account id');
      }
      accountId = id;
    },
    async clearKeyCache(): Promise<void> {
      serverKeys.clear();
      keyVersion = null;
    },
  };
}
