// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { base64ToBytes } from '@bothy/shared/crypto';

import { getMediaBlob } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { openBothyDb } from '../db/idb';
import { decryptMediaBytes } from './encrypt';

/**
 * Local plaintext media cache and the download/decrypt path.
 *
 * A decrypted blob is cached in the existing `media` IndexedDB store by media
 * id, so reopening a channel does not re-download or re-decrypt it. The cache
 * stores plaintext, exactly like decrypted messages; it never leaves the device.
 */

export interface MediaDescriptor {
  readonly id: string;
  readonly key: string;
  readonly mime: string;
}

export interface MediaFetchApi {
  getMediaBlob(id: string): Promise<Blob>;
}

export type MediaLoadErrorCode = 'not_found' | 'network' | 'decrypt';

const ERROR_MESSAGES: Record<MediaLoadErrorCode, string> = {
  not_found: 'Media is not available',
  network: 'Media could not be downloaded',
  decrypt: 'Media could not be decrypted',
};

export class MediaLoadError extends Error {
  readonly code: MediaLoadErrorCode;

  constructor(code: MediaLoadErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'MediaLoadError';
    this.code = code;
  }
}

const endpointsApi: MediaFetchApi = { getMediaBlob };

/**
 * `BlobPart` requires an `ArrayBuffer`-backed view. Copy into a fresh buffer so
 * a shared or cross-realm `Uint8Array` is accepted without a cast.
 */
function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

export async function getCachedMediaBlob(id: string): Promise<Blob | null> {
  const database = await openBothyDb();
  try {
    const entry = await database.get('media', id);
    return entry?.blob ?? null;
  } finally {
    database.close();
  }
}

export async function putCachedMediaBlob(id: string, blob: Blob): Promise<void> {
  const database = await openBothyDb();
  try {
    await database.put('media', { id, blob });
  } finally {
    database.close();
  }
}

export async function removeCachedMediaBlob(id: string): Promise<void> {
  const database = await openBothyDb();
  try {
    await database.delete('media', id);
  } finally {
    database.close();
  }
}

/**
 * A cache read failure must never stop a message from rendering, so it is
 * treated as a miss. A cache write failure is likewise best effort.
 */
async function readCache(id: string): Promise<Blob | null> {
  try {
    return await getCachedMediaBlob(id);
  } catch {
    return null;
  }
}

async function writeCache(id: string, blob: Blob): Promise<void> {
  try {
    await putCachedMediaBlob(id, blob);
  } catch {
    // The blob is already decrypted in memory; a full or broken cache only
    // costs a re-download next time.
  }
}

async function fetchCiphertext(
  id: string,
  api: MediaFetchApi,
): Promise<Uint8Array> {
  let blob: Blob;
  try {
    blob = await api.getMediaBlob(id);
  } catch (error) {
    if (error instanceof ApiClientError && error.code === 'not_found') {
      throw new MediaLoadError('not_found');
    }
    throw new MediaLoadError('network');
  }

  try {
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    throw new MediaLoadError('network');
  }
}

/**
 * Returns the decrypted blob for a descriptor's media id. The cache wins when
 * present; otherwise the ciphertext is downloaded, authenticated, decrypted,
 * cached, and returned. Never logs keys, ciphertext, or plaintext.
 */
export async function loadMediaBlob(
  descriptor: MediaDescriptor,
  api: MediaFetchApi = endpointsApi,
): Promise<Blob> {
  const cached = await readCache(descriptor.id);
  if (cached !== null) {
    return cached;
  }

  const ciphertext = await fetchCiphertext(descriptor.id, api);

  let plaintext: Uint8Array;
  try {
    const key = base64ToBytes(descriptor.key);
    if (key === null) {
      // Shape failure: report it like any other unopenable blob.
      throw new MediaLoadError('decrypt');
    }
    plaintext = await decryptMediaBytes(key, ciphertext);
  } catch {
    throw new MediaLoadError('decrypt');
  }

  const decrypted = new Blob([toBlobPart(plaintext)], { type: descriptor.mime });
  await writeCache(descriptor.id, decrypted);
  return decrypted;
}
