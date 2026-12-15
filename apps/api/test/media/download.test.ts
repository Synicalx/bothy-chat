// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MediaUploadResponse } from '@bothy/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { markMediaDeleted } from '../../src/db';
import { expectBaseHeaders, expectNoCors, readJson, requestApi } from '../helpers';
import { resetDatabase } from '../db/helpers';
import {
  bytesOf,
  downloadMedia,
  makeBlob,
  mediaFixture,
  resetMediaBucket,
  responseBytes,
  TEST_BUCKET,
  TEST_DB,
  uploadMedia,
} from './helpers';

async function storeMedia(cookie: string, blob: Uint8Array): Promise<string> {
  const response = await uploadMedia(blob, { kind: 'image', cookie });
  expect(response.status).toBe(201);
  return (await readJson<MediaUploadResponse>(response)).id;
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
  await resetMediaBucket();
});

describe('GET /api/media/:id', () => {
  it('returns the exact stored ciphertext with private immutable headers', async () => {
    const { cookie } = await mediaFixture();
    const blob = makeBlob(256);
    const id = await storeMedia(cookie, blob);

    const response = await downloadMedia(id, { cookie });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(response.headers.get('Cache-Control')).toBe(
      'private, max-age=31536000, immutable',
    );
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Permissions-Policy')).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expectNoCors(response);
    expect(await responseBytes(response)).toEqual(bytesOf(blob));
  });

  it('keeps a binary blob opaque end to end', async () => {
    const { cookie } = await mediaFixture();
    const blob = new Uint8Array(64);
    for (let index = 0; index < blob.length; index += 1) {
      blob[index] = (index * 7) % 256;
    }
    blob[0] = 0x01;

    const id = await storeMedia(cookie, blob);
    const downloaded = await responseBytes(await downloadMedia(id, { cookie }));

    // Not JSON, not base64, not re-framed: exactly the uploaded bytes.
    expect(downloaded).toEqual(bytesOf(blob));
  });

  it('returns opaque ciphertext to a signed-in member with no server key', async () => {
    const uploader = await mediaFixture('alice');
    const viewer = await mediaFixture('bob');
    const blob = makeBlob(96);
    const id = await storeMedia(uploader.cookie, blob);

    const response = await downloadMedia(id, { cookie: viewer.cookie });

    expect(response.status).toBe(200);
    // The media id is not a capability and no key is involved on the server.
    // The viewer gets the same ciphertext bytes, never a decrypted file.
    expect(await responseBytes(response)).toEqual(bytesOf(blob));
  });

  it('requires a session', async () => {
    const id = crypto.randomUUID();

    const response = await downloadMedia(id);

    expect(response.status).toBe(401);
    expect(await readJson(response)).toEqual({
      error: { code: 'unauthorized', message: 'Unauthorized' },
    });
  });

  it('returns bad_request for a non-UUID id', async () => {
    const { cookie } = await mediaFixture();

    const response = await downloadMedia('not-a-uuid', { cookie });

    expect(response.status).toBe(400);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'bad_request' },
    });
  });

  it('returns not_found for an unknown id', async () => {
    const { cookie } = await mediaFixture();

    const response = await downloadMedia(crypto.randomUUID(), { cookie });

    expect(response.status).toBe(404);
    expectBaseHeaders(response);
    expect(await readJson(response)).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
  });

  it('returns not_found once the row is marked deleted', async () => {
    const { cookie } = await mediaFixture();
    const id = await storeMedia(cookie, makeBlob());

    await markMediaDeleted(TEST_DB, id, new Date().toISOString());

    const response = await downloadMedia(id, { cookie });
    expect(response.status).toBe(404);
    expect(await readJson(response)).toMatchObject({
      error: { code: 'not_found' },
    });
  });

  it('returns not_found when the R2 object is missing', async () => {
    const { cookie } = await mediaFixture();
    const id = await storeMedia(cookie, makeBlob());

    await TEST_BUCKET.delete(`media/${id}`);

    const response = await downloadMedia(id, { cookie });
    expect(response.status).toBe(404);
  });

  it('exposes only GET on a media object', async () => {
    const { cookie } = await mediaFixture();
    const id = await storeMedia(cookie, makeBlob());

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      const response = await downloadMedia(id, { cookie, method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get('Allow'), method).toBe('GET');
    }

    // The exact /api/media collection route still wins over :id.
    const collection = await requestApi('/api/media', { method: 'GET' });
    expect(collection.status).toBe(405);
    expect(collection.headers.get('Allow')).toBe('POST');
  });

  it('rejects a mismatched origin on a read', async () => {
    const { cookie } = await mediaFixture();
    const id = await storeMedia(cookie, makeBlob());

    const response = await downloadMedia(id, {
      cookie,
      origin: 'https://evil.example.com',
    });

    expect(response.status).toBe(403);
  });
});
