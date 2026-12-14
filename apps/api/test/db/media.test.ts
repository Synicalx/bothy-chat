// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { MEDIA_RETENTION_DAYS } from '@bothy/shared/config';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getMedia,
  insertMedia,
  listExpiredMedia,
  markMediaDeleted,
  mediaRetentionCutoff,
} from '../../src/db';
import {
  createTestAccount,
  expectPresent,
  resetDatabase,
  TEST_DB,
} from './helpers';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;

describe('media queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('inserts and reads media metadata', async () => {
    const account = await createTestAccount();
    const media = await insertMedia(TEST_DB, {
      id: 'media-1',
      accountId: account.id,
      kind: 'image',
      bytes: 1234,
      createdAt: '2026-12-11T10:00:00.000Z',
    });

    expect(media).toEqual({
      id: 'media-1',
      accountId: account.id,
      kind: 'image',
      bytes: 1234,
      createdAt: '2026-12-11T10:00:00.000Z',
      deletedAt: null,
    });
    expect(await getMedia(TEST_DB, 'media-1')).toEqual(media);
    expect(await getMedia(TEST_DB, 'missing')).toBeNull();
  });

  it('marks media deleted exactly once', async () => {
    const account = await createTestAccount();
    await insertMedia(TEST_DB, {
      id: 'media-1',
      accountId: account.id,
      kind: 'image',
      bytes: 10,
      createdAt: '2026-12-11T10:00:00.000Z',
    });

    const deleted = expectPresent(
      await markMediaDeleted(
        TEST_DB,
        'media-1',
        '2026-12-11T11:00:00.000Z',
      ),
    );
    expect(deleted.deletedAt).toBe('2026-12-11T11:00:00.000Z');
    expect(
      await markMediaDeleted(
        TEST_DB,
        'media-1',
        '2026-12-11T11:01:00.000Z',
      ),
    ).toBeNull();
  });

  it('computes the retention cutoff from shared config', () => {
    expect(mediaRetentionCutoff(NOW)).toBe(
      new Date(NOW.getTime() - MEDIA_RETENTION_DAYS * DAY_MS).toISOString(),
    );
  });

  it('lists old, undeleted, non-avatar media in age order', async () => {
    const account = await createTestAccount();
    const old = new Date(NOW.getTime() - (MEDIA_RETENTION_DAYS + 1) * DAY_MS);
    const older = new Date(NOW.getTime() - (MEDIA_RETENTION_DAYS + 2) * DAY_MS);

    await insertMedia(TEST_DB, {
      id: 'old-image',
      accountId: account.id,
      kind: 'image',
      bytes: 1,
      createdAt: old.toISOString(),
    });
    await insertMedia(TEST_DB, {
      id: 'older-image',
      accountId: account.id,
      kind: 'image',
      bytes: 1,
      createdAt: older.toISOString(),
    });
    await insertMedia(TEST_DB, {
      id: 'old-avatar',
      accountId: account.id,
      kind: 'avatar',
      bytes: 1,
      createdAt: older.toISOString(),
    });
    await insertMedia(TEST_DB, {
      id: 'recent',
      accountId: account.id,
      kind: 'image',
      bytes: 1,
      createdAt: NOW.toISOString(),
    });
    await insertMedia(TEST_DB, {
      id: 'already-deleted',
      accountId: account.id,
      kind: 'image',
      bytes: 1,
      createdAt: older.toISOString(),
    });
    await markMediaDeleted(
      TEST_DB,
      'already-deleted',
      '2026-12-11T11:00:00.000Z',
    );

    expect(
      (await listExpiredMedia(TEST_DB, NOW)).map((row) => row.id),
    ).toEqual(['older-image', 'old-image']);

    expect(
      (await listExpiredMedia(TEST_DB, NOW, 1)).map((row) => row.id),
    ).toEqual(['older-image']);
  });
});
