// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it, vi } from 'vitest';

import type { KeyStatus } from '../keys/types';
import { createSendKeys, type SendKeysDeps } from './send-keys';

function status(overrides: Partial<KeyStatus> = {}): KeyStatus {
  return {
    keyVersion: 1,
    serverKeyVersion: 1,
    rotationState: 'idle',
    hasKeys: true,
    needsUnlock: false,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<SendKeysDeps> = {}): SendKeysDeps {
  return {
    getCachedKeyVersion: vi.fn(async () => 3),
    getServerKey: vi.fn(async () => new Uint8Array(32).fill(7)),
    refresh: vi.fn(async () => status()),
    getPrivateKeyBundle: vi.fn(() => new Uint8Array(16).fill(1)),
    onStatus: vi.fn(),
    onNeedsUnlock: vi.fn(),
    ...overrides,
  };
}

describe('createSendKeys', () => {
  it('reports the held version and falls back to zero when none is cached', async () => {
    const deps = makeDeps();
    const keys = createSendKeys(deps);

    await expect(keys.getKeyVersion()).resolves.toBe(3);

    const empty = createSendKeys(
      makeDeps({ getCachedKeyVersion: vi.fn(async () => null) }),
    );
    await expect(empty.getKeyVersion()).resolves.toBe(0);
  });

  it('reads the server key from the injected cache', async () => {
    const deps = makeDeps();
    const keys = createSendKeys(deps);

    await keys.getServerKey(2);
    expect(deps.getServerKey).toHaveBeenCalledWith(2);
  });

  it('refreshes with the current bundle and reports the status', async () => {
    const next = status({ keyVersion: 4, serverKeyVersion: 4 });
    const bundle = new Uint8Array(16).fill(2);
    const deps = makeDeps({
      refresh: vi.fn(async () => next),
      getPrivateKeyBundle: vi.fn(() => bundle),
    });
    const keys = createSendKeys(deps);

    await keys.refresh();

    expect(deps.refresh).toHaveBeenCalledWith(bundle);
    expect(deps.onStatus).toHaveBeenCalledWith(next);
    expect(deps.onNeedsUnlock).not.toHaveBeenCalled();
  });

  it('asks for the password when a new seal exists and no bundle is held', async () => {
    const deps = makeDeps({
      refresh: vi.fn(async () =>
        status({ hasKeys: false, needsUnlock: true }),
      ),
      getPrivateKeyBundle: vi.fn(() => null),
    });
    const keys = createSendKeys(deps);

    await keys.refresh();

    expect(deps.onStatus).toHaveBeenCalled();
    expect(deps.onNeedsUnlock).toHaveBeenCalledTimes(1);
  });

  it('does not ask for the password when no seal needs opening', async () => {
    const deps = makeDeps({
      refresh: vi.fn(async () => status({ hasKeys: false })),
      getPrivateKeyBundle: vi.fn(() => null),
    });
    const keys = createSendKeys(deps);

    await keys.refresh();

    expect(deps.onNeedsUnlock).not.toHaveBeenCalled();
  });
});
