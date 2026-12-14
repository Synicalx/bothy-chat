// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64, randomBytes } from '@bothy/shared/crypto';

import { ApiClientError } from '../api/transport';
import { openBothyDb } from '../db/idb';
import {
  MediaLoadError,
  getCachedMediaBlob,
  loadMediaBlob,
  putCachedMediaBlob,
  removeCachedMediaBlob,
} from './cache';
import type { MediaFetchApi } from './cache';
import { encryptMediaBytes } from './encrypt';

/**
 * jsdom's `Blob` is not recognised by Node's `structuredClone`, which
 * fake-indexeddb uses for every stored value. Node's own Blob is, so the cache
 * tests use it as the global. Production still uses the browser Blob.
 */
beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob);
  const database = await openBothyDb();
  try {
    await database.clear('media');
  } finally {
    database.close();
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const PLAINTEXT = new Uint8Array([11, 22, 33, 44, 55]);

/** Blob only accepts ArrayBuffer-backed views; copy like the cache does. */
function blobFromBytes(bytes: Uint8Array, type = ''): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type });
}

function descriptor(key: Uint8Array): {
  readonly id: string;
  readonly key: string;
  readonly mime: string;
} {
  return {
    id: crypto.randomUUID(),
    key: bytesToBase64(key),
    mime: 'image/webp',
  };
}

function countingApi(ciphertext: Uint8Array): MediaFetchApi & {
  readonly calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    async getMediaBlob(id: string): Promise<Blob> {
      calls.push(id);
      return blobFromBytes(ciphertext);
    },
  };
}

describe('loadMediaBlob', () => {
  it('fetches, decrypts, and caches on the first load and hits the cache on the second', async () => {
    const key = randomBytes(32);
    const encrypted = await encryptMediaBytes(PLAINTEXT, key);
    const media = descriptor(key);
    const api = countingApi(encrypted.ciphertext);

    const first = await loadMediaBlob(media, api);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(PLAINTEXT);
    expect(first.type).toBe('image/webp');
    expect(api.calls).toEqual([media.id]);

    const cached = await getCachedMediaBlob(media.id);
    expect(cached).not.toBeNull();

    const second = await loadMediaBlob(media, api);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(PLAINTEXT);
    expect(api.calls).toEqual([media.id]);
  });

  it('returns a cache hit without touching the network', async () => {
    const cachedBlob = blobFromBytes(PLAINTEXT, 'image/webp');
    const id = crypto.randomUUID();
    await putCachedMediaBlob(id, cachedBlob);

    const api: MediaFetchApi = {
      async getMediaBlob(): Promise<Blob> {
        throw new Error('network should not be used');
      },
    };

    const loaded = await loadMediaBlob(
      { id, key: bytesToBase64(randomBytes(32)), mime: 'image/webp' },
      api,
    );
    expect(new Uint8Array(await loaded.arrayBuffer())).toEqual(PLAINTEXT);
  });

  it('maps a not_found API error to MediaLoadError not_found', async () => {
    const api: MediaFetchApi = {
      async getMediaBlob(): Promise<Blob> {
        throw new ApiClientError('api', 'not_found');
      },
    };

    await expect(
      loadMediaBlob(descriptor(randomBytes(32)), api),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      loadMediaBlob(descriptor(randomBytes(32)), api),
    ).rejects.toBeInstanceOf(MediaLoadError);
  });

  it('maps network and unexpected API failures to network', async () => {
    const media = descriptor(randomBytes(32));

    await expect(
      loadMediaBlob(media, {
        async getMediaBlob(): Promise<Blob> {
          throw new ApiClientError('network');
        },
      }),
    ).rejects.toMatchObject({ code: 'network' });

    await expect(
      loadMediaBlob(media, {
        async getMediaBlob(): Promise<Blob> {
          throw new Error('unexpected');
        },
      }),
    ).rejects.toMatchObject({ code: 'network' });
  });

  it('maps a bad key to MediaLoadError decrypt', async () => {
    const encrypted = await encryptMediaBytes(PLAINTEXT, randomBytes(32));
    const api = countingApi(encrypted.ciphertext);

    await expect(
      loadMediaBlob(descriptor(randomBytes(32)), api),
    ).rejects.toMatchObject({ code: 'decrypt' });
  });

  it('maps a malformed base64 key to MediaLoadError decrypt', async () => {
    const encrypted = await encryptMediaBytes(PLAINTEXT, randomBytes(32));
    const api = countingApi(encrypted.ciphertext);

    await expect(
      loadMediaBlob(
        { id: crypto.randomUUID(), key: 'not base64!', mime: 'image/webp' },
        api,
      ),
    ).rejects.toMatchObject({ code: 'decrypt' });
  });

  it('maps a tampered ciphertext to MediaLoadError decrypt', async () => {
    const key = randomBytes(32);
    const encrypted = await encryptMediaBytes(PLAINTEXT, key);
    encrypted.ciphertext[encrypted.ciphertext.length - 1] =
      (encrypted.ciphertext[encrypted.ciphertext.length - 1] ?? 0) ^ 0xff;

    await expect(
      loadMediaBlob(descriptor(key), countingApi(encrypted.ciphertext)),
    ).rejects.toMatchObject({ code: 'decrypt' });
  });
});

describe('media cache store', () => {
  it('puts, reads, and removes a blob by id', async () => {
    const id = crypto.randomUUID();
    const blob = blobFromBytes(PLAINTEXT, 'image/png');

    await putCachedMediaBlob(id, blob);
    const stored = await getCachedMediaBlob(id);
    expect(stored).not.toBeNull();
    expect(stored?.type).toBe('image/png');
    expect(new Uint8Array(await (stored as Blob).arrayBuffer())).toEqual(
      PLAINTEXT,
    );

    await removeCachedMediaBlob(id);
    await expect(getCachedMediaBlob(id)).resolves.toBeNull();
  });
});
