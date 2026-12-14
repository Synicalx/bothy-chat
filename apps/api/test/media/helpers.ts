// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { env } from 'cloudflare:test';

import { BLOB_VERSION } from '../../src/crypto';
import { createSessionFor } from '../admin/helpers';
import { seedAccount, type SeededAccount } from '../auth/helpers';
import { requestApi, TEST_ORIGIN } from '../helpers';

export const TEST_DB: D1Database = env.DB;
export const TEST_BUCKET: R2Bucket = env.MEDIA;

export const MEDIA_CONTENT_TYPE = 'application/octet-stream';

/** Remove every object so one test never leaks uploads into the next. */
export async function resetMediaBucket(): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const listed = await TEST_BUCKET.list(cursor === undefined ? {} : { cursor });
    if (listed.objects.length > 0) {
      await TEST_BUCKET.delete(listed.objects.map((object) => object.key));
    }
    if (!listed.truncated) {
      return;
    }
    cursor = listed.cursor;
  }
}

export async function bucketKeys(): Promise<string[]> {
  const listed = await TEST_BUCKET.list();
  return listed.objects.map((object) => object.key);
}

export interface MediaFixture extends SeededAccount {
  readonly cookie: string;
}

export async function mediaFixture(
  username = 'alice',
): Promise<MediaFixture> {
  const seeded = await seedAccount({ username });
  const session = await createSessionFor(seeded.account);
  return { ...seeded, cookie: session.cookie };
}

/** A shape-valid `0x01` blob. The server never decrypts or inspects it. */
export function makeBlob(length = 64, versionByte = BLOB_VERSION): Uint8Array {
  const bytes = new Uint8Array(length);
  const chunk = 0x8000;
  for (let offset = 0; offset < length; offset += chunk) {
    crypto.getRandomValues(
      bytes.subarray(offset, Math.min(offset + chunk, length)),
    );
  }
  if (length > 0) {
    bytes[0] = versionByte;
  }
  return bytes;
}

export interface UploadOptions {
  readonly kind?: string;
  readonly extraQuery?: string;
  readonly cookie?: string;
  readonly contentType?: string;
  readonly method?: string;
  /** `null` omits Origin entirely; defaults to the exact test origin. */
  readonly origin?: string | null;
  readonly headers?: Record<string, string>;
}

/** POST a raw `application/octet-stream` body with the mutation headers. */
export function uploadMedia(
  body: BodyInit | undefined,
  options: UploadOptions = {},
): Promise<Response> {
  const query =
    options.kind === undefined ? '' : `?kind=${encodeURIComponent(options.kind)}`;
  const extra = options.extraQuery ?? '';
  return requestApi(`/api/media${query}${extra}`, {
    method: options.method ?? 'POST',
    origin: options.origin === null ? undefined : (options.origin ?? TEST_ORIGIN),
    cookie: options.cookie,
    headers: {
      'Content-Type': options.contentType ?? MEDIA_CONTENT_TYPE,
      'X-Bothy': '1',
      ...options.headers,
    },
    body,
  });
}

export function downloadMedia(
  id: string,
  options: {
    readonly cookie?: string;
    readonly method?: string;
    readonly origin?: string | null;
  } = {},
): Promise<Response> {
  return requestApi(`/api/media/${id}`, {
    method: options.method ?? 'GET',
    origin: options.origin === null ? undefined : (options.origin ?? TEST_ORIGIN),
    cookie: options.cookie,
  });
}

export function bytesOf(value: Uint8Array): number[] {
  return Array.from(value);
}

export async function responseBytes(response: Response): Promise<number[]> {
  return Array.from(new Uint8Array(await response.arrayBuffer()));
}

export async function objectBytes(key: string): Promise<number[] | null> {
  const object = await TEST_BUCKET.get(key);
  if (object === null) {
    return null;
  }
  return Array.from(new Uint8Array(await object.arrayBuffer()));
}
