// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MediaUploadResponse } from '@bothy/shared';
import { MEDIA_KINDS } from '@bothy/shared';
import { MEDIA_FRAMING_BYTES, MAX_UPLOAD_BYTES } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import { BLOB_MIN_BYTES } from '../../src/crypto';
import { getMedia } from '../../src/db';
import { expectPresent, resetDatabase } from '../db/helpers';
import {
  expectBaseHeaders,
  expectNoCors,
  readJson,
} from '../helpers';
import {
  bucketKeys,
  bytesOf,
  makeBlob,
  mediaFixture,
  MEDIA_CONTENT_TYPE,
  objectBytes,
  resetMediaBucket,
  TEST_BUCKET,
  TEST_DB,
  uploadMedia,
} from './helpers';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

beforeEach(async () => {
  await resetDatabase(TEST_DB);
  await resetMediaBucket();
});

describe('POST /api/media', () => {
  it('requires a session', async () => {
    const response = await uploadMedia(makeBlob(), { kind: 'image' });

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
    expect(await bucketKeys()).toEqual([]);

    const count = await TEST_DB.prepare(
      'SELECT COUNT(*) AS count FROM media',
    ).first<{ count: number }>();
    expect(count?.count).toBe(0);
  });

  it('stores the exact ciphertext in R2 and inserts the media row', async () => {
    const { account, cookie } = await mediaFixture();
    const blob = makeBlob(128);

    const response = await uploadMedia(blob, { kind: 'image', cookie });

    expect(response.status).toBe(201);
    expectBaseHeaders(response);
    expectNoCors(response);

    const body = await readJson<MediaUploadResponse>(response);
    expect(body.id).toMatch(UUID_PATTERN);
    expect(body.bytes).toBe(blob.byteLength);

    const key = `media/${body.id}`;
    expect(await bucketKeys()).toEqual([key]);
    expect(await objectBytes(key)).toEqual(bytesOf(blob));

    const object = await TEST_BUCKET.get(key);
    expect(object).not.toBeNull();
    expect(object?.httpMetadata?.contentType).toBe(MEDIA_CONTENT_TYPE);
    expect(object?.customMetadata).toEqual({});

    const row = expectPresent(await getMedia(TEST_DB, body.id));
    expect(row.accountId).toBe(account.id);
    expect(row.kind).toBe('image');
    expect(row.bytes).toBe(blob.byteLength);
    expect(Number.isNaN(Date.parse(row.createdAt))).toBe(false);
    expect(row.deletedAt).toBeNull();
  });

  it('accepts every documented kind', async () => {
    const { cookie } = await mediaFixture();

    for (const kind of MEDIA_KINDS) {
      const response = await uploadMedia(makeBlob(48), { kind, cookie });
      expect(response.status, kind).toBe(201);
      const body = await readJson<MediaUploadResponse>(response);
      expect(expectPresent(await getMedia(TEST_DB, body.id)).kind).toBe(kind);
    }
  });

  it('requires application/octet-stream', async () => {
    const { cookie } = await mediaFixture();

    for (const contentType of ['application/json', 'text/plain']) {
      const response = await uploadMedia(makeBlob(), {
        kind: 'image',
        cookie,
        contentType,
      });
      expect(response.status, contentType).toBe(415);
      expect(await readJson(response)).toEqual({
        error: {
          code: 'unsupported_media_type',
          message: 'Unsupported media type',
        },
      });
    }

    expect(await bucketKeys()).toEqual([]);
  });

  it('exposes only POST on the collection', async () => {
    const response = await uploadMedia(undefined, { method: 'GET' });

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
    expect(await readJson(response)).toMatchObject({
      error: { code: 'method_not_allowed' },
    });
  });

  it('rejects a missing, unknown, or extra query parameter', async () => {
    const { cookie } = await mediaFixture();

    const missing = await uploadMedia(makeBlob(), { cookie });
    expect(missing.status).toBe(400);

    const unknown = await uploadMedia(makeBlob(), { kind: 'document', cookie });
    expect(unknown.status).toBe(400);

    const extra = await uploadMedia(makeBlob(), {
      kind: 'image',
      extraQuery: '&extra=1',
      cookie,
    });
    expect(extra.status).toBe(400);

    expect(await bucketKeys()).toEqual([]);
  });

  it('rejects an empty body and invalid framing', async () => {
    const { cookie } = await mediaFixture();

    const empty = await uploadMedia(undefined, { kind: 'image', cookie });
    expect(empty.status).toBe(400);

    const tooShort = await uploadMedia(makeBlob(BLOB_MIN_BYTES - 1), {
      kind: 'image',
      cookie,
    });
    expect(tooShort.status).toBe(400);

    const wrongVersion = await uploadMedia(makeBlob(64, 0x02), {
      kind: 'image',
      cookie,
    });
    expect(wrongVersion.status).toBe(400);

    expect(await bucketKeys()).toEqual([]);
  });

  it('returns payload_too_large for a body over the cap', async () => {
    const { cookie } = await mediaFixture();
    const oversized = new Uint8Array(MAX_UPLOAD_BYTES + MEDIA_FRAMING_BYTES + 1);
    oversized[0] = 0x01;

    const response = await uploadMedia(oversized, { kind: 'image', cookie });

    expect(response.status).toBe(413);
    expect(await readJson(response)).toEqual({
      error: { code: 'payload_too_large', message: 'Payload too large' },
    });
    expect(await bucketKeys()).toEqual([]);
  });

  it('requires the exact origin and X-Bothy header', async () => {
    const { cookie } = await mediaFixture();

    const noOrigin = await uploadMedia(makeBlob(), {
      kind: 'image',
      cookie,
      origin: null,
    });
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await uploadMedia(makeBlob(), {
      kind: 'image',
      cookie,
      origin: 'https://evil.example.com',
    });
    expect(wrongOrigin.status).toBe(403);

    const noXBothy = await uploadMedia(makeBlob(), {
      kind: 'image',
      cookie,
      headers: { 'X-Bothy': '' },
    });
    expect(noXBothy.status).toBe(403);

    expect(await bucketKeys()).toEqual([]);
  });
});
