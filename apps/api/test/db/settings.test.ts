// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  bumpConfigVersion,
  getConfigVersion,
  getRotationState,
  getServerCreatedAt,
  getServerState,
  getSetting,
  initializeServerState,
  setRotationState,
  setServerCreatedAt,
  setSetting,
} from '../../src/db';
import { resetDatabase, TEST_DB } from './helpers';

describe('settings and server state queries', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('gets and upserts arbitrary settings', async () => {
    expect(await getSetting(TEST_DB, 'custom.key')).toBeNull();

    await setSetting(TEST_DB, 'custom.key', 'one');
    expect(await getSetting(TEST_DB, 'custom.key')).toBe('one');

    await setSetting(TEST_DB, 'custom.key', 'two');
    expect(await getSetting(TEST_DB, 'custom.key')).toBe('two');
  });

  it('defaults server state when rows are absent', async () => {
    expect(await getRotationState(TEST_DB)).toBe('idle');
    expect(await getConfigVersion(TEST_DB)).toBe(0);
    expect(await getServerCreatedAt(TEST_DB)).toBeNull();
    expect(await getServerState(TEST_DB)).toEqual({
      keyVersion: 0,
      rotationState: 'idle',
      createdAt: null,
      configVersion: 0,
    });
  });

  it('stores rotation state and server creation time', async () => {
    await setRotationState(TEST_DB, 'pending');
    expect(await getRotationState(TEST_DB)).toBe('pending');

    await setServerCreatedAt(TEST_DB, '2026-12-11T10:00:00.000Z');
    expect(await getServerCreatedAt(TEST_DB)).toBe('2026-12-11T10:00:00.000Z');
  });

  it('bumps the config version atomically from zero', async () => {
    expect(await bumpConfigVersion(TEST_DB)).toBe(1);
    expect(await bumpConfigVersion(TEST_DB)).toBe(2);
    expect(await bumpConfigVersion(TEST_DB)).toBe(3);
    expect(await getConfigVersion(TEST_DB)).toBe(3);
  });

  it('initializes server state without overwriting existing rows', async () => {
    await initializeServerState(TEST_DB, {
      createdAt: '2026-12-11T10:00:00.000Z',
      keyVersion: 1,
      rotationState: 'granting',
      configVersion: 7,
    });

    expect(await getServerState(TEST_DB)).toEqual({
      keyVersion: 1,
      rotationState: 'granting',
      createdAt: '2026-12-11T10:00:00.000Z',
      configVersion: 7,
    });

    await initializeServerState(TEST_DB, {
      createdAt: '2027-01-01T00:00:00.000Z',
      keyVersion: 9,
      rotationState: 'idle',
      configVersion: 0,
    });

    expect(await getServerState(TEST_DB)).toEqual({
      keyVersion: 1,
      rotationState: 'granting',
      createdAt: '2026-12-11T10:00:00.000Z',
      configVersion: 7,
    });
  });

  it('rejects corrupt stored state instead of guessing', async () => {
    await setSetting(TEST_DB, 'server.key_version', 'not-a-number');
    await expect(getServerState(TEST_DB)).rejects.toThrow();

    await setSetting(TEST_DB, 'server.key_version', '1');
    await setSetting(TEST_DB, 'server.rotation_state', 'unknown');
    await expect(getRotationState(TEST_DB)).rejects.toThrow();
  });
});
