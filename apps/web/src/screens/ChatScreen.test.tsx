// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_HIDDEN_MS } from '@bothy/shared/config';

import type { OutboxState, SendKeys } from '../messages/sender';
import type { KeyService } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { idbKeyStore } from '../db/key-store';
import { renderWithApp } from '../test/app-context';
import {
  makeChannel,
  makeMember,
  makeOutboxState,
  makeSyncState,
} from '../test/chat-context';
import type { AppContextValue } from '../state/app';
import type { SyncState } from '../sync/service';
import type { TransportState } from '../transport/polling';
import { ChatScreen } from './ChatScreen';

const mocks = vi.hoisted(() => ({
  hydrate: vi.fn(),
  maintain: vi.fn(),
  bootstrapFirstKey: vi.fn(),
  setCachedAccountId: vi.fn(),
  getMessagesForChannel: vi.fn(),
  markChannelRead: vi.fn(),
  setLastChannelId: vi.fn(),
  getLastChannelId: vi.fn(),
  syncGetState: vi.fn(),
  syncStart: vi.fn(),
  syncStop: vi.fn(),
  syncOnce: vi.fn(),
  refreshUnread: vi.fn(),
  syncState: null as SyncState | null,
  outboxState: {
    items: [],
    sending: false,
    needsUnlock: false,
    lastError: null,
  } as OutboxState,
  transportStart: vi.fn(),
  transportStop: vi.fn(),
  transportSend: vi.fn(async (_envelope: unknown) => undefined),
  transportListeners: new Set<(state: TransportState) => void>(),
  sendKeys: null as SendKeys | null,
}));

vi.mock('../keys/bootstrap', () => ({
  bootstrapFirstKey: mocks.bootstrapFirstKey,
}));

vi.mock('../db/key-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/key-store')>();
  return { ...actual, setCachedAccountId: mocks.setCachedAccountId };
});

vi.mock('../messages/store', () => ({
  getMessagesForChannel: mocks.getMessagesForChannel,
  markChannelRead: mocks.markChannelRead,
  setLastChannelId: mocks.setLastChannelId,
  getLastChannelId: mocks.getLastChannelId,
}));

vi.mock('../sync/service', () => {
  class SyncService {
    getState(): SyncState | null {
      return mocks.syncGetState();
    }

    start(onUpdate: (state: SyncState) => void): void {
      mocks.syncStart(onUpdate);
      const state = mocks.syncGetState();
      if (state !== null) {
        onUpdate(state);
      }
    }

    stop(): void {
      mocks.syncStop();
    }

    async syncOnce(): Promise<SyncState | null> {
      mocks.syncOnce();
      return mocks.syncGetState();
    }

    async catchUp(): Promise<SyncState | null> {
      return mocks.syncGetState();
    }

    async refreshUnread(): Promise<SyncState | null> {
      mocks.refreshUnread();
      return mocks.syncGetState();
    }

    onVisibilityChange(): void {
      // No polling in the fake.
    }
  }

  return { SyncService };
});

vi.mock('../messages/sender', () => {
  class OutboxSender {
    constructor(_api: unknown, keys: SendKeys) {
      mocks.sendKeys = keys;
    }

    getState(): OutboxState {
      return mocks.outboxState;
    }

    async retry(): Promise<OutboxState> {
      return mocks.outboxState;
    }

    async drain(): Promise<OutboxState> {
      return mocks.outboxState;
    }

    async enqueue(): Promise<never> {
      throw new Error('not used in the shell test');
    }

    start(): void {
      // The fake transport drives the state directly.
    }

    stop(): void {
      // No loop.
    }
  }

  return { OutboxSender };
});

vi.mock('../transport/polling', () => {
  class PollingTransport {
    getState(): TransportState {
      return {
        sync: mocks.syncState as SyncState,
        outbox: mocks.outboxState,
      };
    }

    subscribe(listener: (state: TransportState) => void): () => void {
      mocks.transportListeners.add(listener);
      listener(this.getState());
      return () => {
        mocks.transportListeners.delete(listener);
      };
    }

    start(): void {
      mocks.transportStart();
    }

    stop(): void {
      mocks.transportStop();
      mocks.transportListeners.clear();
    }

    async send(envelope: unknown): Promise<void> {
      await mocks.transportSend(envelope);
    }
  }

  return { PollingTransport };
});

const privateKeyBundle = new Uint8Array(1216).fill(9);

function keyStatus(overrides: Partial<KeyStatus> = {}): KeyStatus {
  return {
    keyVersion: 1,
    serverKeyVersion: 1,
    rotationState: 'idle',
    hasKeys: true,
    needsUnlock: false,
    ...overrides,
  };
}

function renderChat(overrides: Partial<AppContextValue> = {}) {
  return renderWithApp(<ChatScreen />, {
    session: { account: { id: 1, username: 'alex', role: 'admin' } },
    keyMaterial: { wrappingKey: null, privateKeyBundle },
    keyService: {
      hydrate: mocks.hydrate,
      maintain: mocks.maintain,
    } as unknown as KeyService,
    ...overrides,
  });
}

beforeEach(() => {
  mocks.hydrate.mockReset();
  mocks.maintain.mockReset();
  mocks.bootstrapFirstKey.mockReset();
  mocks.setCachedAccountId.mockReset();
  mocks.getMessagesForChannel.mockReset();
  mocks.markChannelRead.mockReset();
  mocks.setLastChannelId.mockReset();
  mocks.getLastChannelId.mockReset();
  mocks.syncGetState.mockReset();
  mocks.syncStart.mockReset();
  mocks.syncStop.mockReset();
  mocks.syncOnce.mockReset();
  mocks.refreshUnread.mockReset();
  mocks.transportStart.mockReset();
  mocks.transportStop.mockReset();
  mocks.transportSend.mockReset();
  mocks.transportListeners.clear();
  mocks.outboxState = makeOutboxState();
  mocks.sendKeys = null;

  mocks.hydrate.mockResolvedValue(keyStatus());
  mocks.maintain.mockResolvedValue(keyStatus());
  mocks.bootstrapFirstKey.mockResolvedValue(new Uint8Array(32).fill(3));
  mocks.setCachedAccountId.mockResolvedValue(undefined);
  mocks.getMessagesForChannel.mockResolvedValue([]);
  mocks.markChannelRead.mockResolvedValue(undefined);
  mocks.setLastChannelId.mockResolvedValue(undefined);
  mocks.getLastChannelId.mockResolvedValue(null);

  mocks.syncState = makeSyncState({
    channels: [makeChannel({ id: 1, name: 'general' })],
    members: [makeMember({ id: 1, username: 'alex' })],
    caughtUp: true,
  });
  mocks.syncGetState.mockImplementation(() => mocks.syncState);

  window.history.replaceState(null, '', '/chat');
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('ChatScreen key onboarding', () => {
  it('shows the shared loading screen while opening', () => {
    mocks.hydrate.mockReturnValue(new Promise(() => undefined));
    renderChat({
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    });

    expect(screen.getByRole('status')).toHaveTextContent(/^loading$/i);
    expect(screen.queryByText('Opening…')).not.toBeInTheDocument();
  });

  it('hydrates cached keys after a session-only reload and renders the channel shell', async () => {
    const status = keyStatus();
    mocks.hydrate.mockResolvedValue(status);
    const result = renderChat({
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    });

    expect(
      await screen.findByRole('heading', { name: 'general' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Example Chat')).toBeInTheDocument();
    expect(mocks.hydrate).toHaveBeenCalledWith(null);
    expect(result.context.setKeyStatus).toHaveBeenCalledWith(status);
    expect(mocks.transportStart).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/channels/1');
    expect(document.body.textContent).not.toMatch(/version/i);
    expect(document.body.textContent).not.toMatch(/\bkey\b/i);
  });

  it('creates version one for an admin and then hydrates again', async () => {
    mocks.hydrate
      .mockResolvedValueOnce(
        keyStatus({ keyVersion: 0, serverKeyVersion: 0, hasKeys: false }),
      )
      .mockResolvedValueOnce(
        keyStatus({ keyVersion: 0, serverKeyVersion: 1, hasKeys: false, needsUnlock: true }),
      );

    renderChat({
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    });

    await waitFor(() => {
      expect(mocks.bootstrapFirstKey).toHaveBeenCalledWith(1, 'admin', 0);
    });

    expect(mocks.hydrate).toHaveBeenCalledTimes(2);
    expect(mocks.hydrate).toHaveBeenLastCalledWith(null);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/unlock');
    });
    expect(mocks.transportStart).not.toHaveBeenCalled();
  });

  it('runs maintenance once on mount and then on the interval', async () => {
    vi.useFakeTimers();
    renderChat({ keyStatus: keyStatus() });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.maintain).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_HIDDEN_MS);
    });

    expect(mocks.maintain).toHaveBeenCalledTimes(2);
  });

  it('moves a signed-in account with no key to the waiting screen', async () => {
    mocks.hydrate.mockResolvedValue(
      keyStatus({ keyVersion: 0, hasKeys: false, needsUnlock: false }),
    );

    renderChat();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/waiting');
    });
    expect(mocks.transportStart).not.toHaveBeenCalled();
  });

  it('asks for the password when a seal exists but no bundle is cached', async () => {
    mocks.hydrate.mockResolvedValue(
      keyStatus({ keyVersion: 0, hasKeys: false, needsUnlock: true }),
    );

    renderChat();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/unlock');
    });
  });

  it('clears the session and returns to login on a 401 from key maintenance', async () => {
    const { ApiClientError } = await import('../api/transport');
    mocks.maintain.mockRejectedValue(new ApiClientError('api', 'unauthorized'));

    const result = renderChat({ keyStatus: keyStatus() });

    await waitFor(() => {
      expect(result.context.setSession).toHaveBeenCalledWith(null);
    });
    expect(window.location.pathname).toBe('/login');
  });

  it('logs out through the app context and shows a busy label', async () => {
    let finish: (() => void) | undefined;
    const logout = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();

    renderChat({ keyStatus: keyStatus(), logout });

    const button = await screen.findByRole('button', { name: 'Log out' });
    await user.click(button);

    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Logging out…' })).toBeDisabled();

    finish?.();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Log out' })).toBeEnabled();
    });
  });

  it('starts the transport only once keys are ready and stops it on unmount', async () => {
    const { unmount } = renderChat({ keyStatus: keyStatus() });

    await screen.findByRole('heading', { name: 'general' });
    expect(mocks.transportStart).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.transportStop).toHaveBeenCalledTimes(1);
  });

  it('wires the outbox key adapter to the cache and key service', async () => {
    const getCachedKeyVersion = vi
      .spyOn(idbKeyStore, 'getCachedKeyVersion')
      .mockResolvedValue(4);
    const getServerKey = vi.fn(async () => new Uint8Array(32).fill(5));
    const next = keyStatus({ keyVersion: 4, serverKeyVersion: 4 });
    const refresh = vi.fn(async () => next);
    const keyService = {
      hydrate: mocks.hydrate,
      maintain: mocks.maintain,
      getServerKey,
      refresh,
    } as unknown as KeyService;

    const result = renderChat({ keyStatus: keyStatus(), keyService });

    await screen.findByRole('heading', { name: 'general' });
    const keys = mocks.sendKeys;
    if (keys === null) {
      throw new Error('OutboxSender did not receive the key adapter');
    }

    await expect(keys.getKeyVersion()).resolves.toBe(4);
    expect(getCachedKeyVersion).toHaveBeenCalledTimes(1);

    await keys.getServerKey(4);
    expect(getServerKey).toHaveBeenCalledWith(4);

    await keys.refresh();
    expect(refresh).toHaveBeenCalledWith(privateKeyBundle);
    expect(result.context.setKeyStatus).toHaveBeenLastCalledWith(next);
  });
});

describe('ChatScreen sync failures', () => {
  it('clears the session and routes to login when sync reports unauthorized', async () => {
    mocks.syncState = makeSyncState({
      channels: [makeChannel({ id: 1, name: 'general' })],
      members: [makeMember({ id: 1, username: 'alex' })],
      caughtUp: false,
      error: 'unauthorized',
    });

    const result = renderChat({ keyStatus: keyStatus() });

    await waitFor(() => {
      expect(result.context.setSession).toHaveBeenCalledWith(null);
    });
    expect(window.location.pathname).toBe('/login');
  });

  it('clears the session and routes to login when the outbox reports unauthorized', async () => {
    mocks.outboxState = makeOutboxState({ lastError: 'unauthorized' });

    const result = renderChat({ keyStatus: keyStatus() });

    await waitFor(() => {
      expect(result.context.setSession).toHaveBeenCalledWith(null);
    });
    expect(window.location.pathname).toBe('/login');
  });

  it('routes to unlock when a queued send has no local bundle', async () => {
    mocks.outboxState = makeOutboxState({ needsUnlock: true });

    renderChat({
      keyStatus: keyStatus(),
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/unlock');
    });
  });

  it('keeps the shell and shows an unlock notice when a bundle is still held', async () => {
    mocks.outboxState = makeOutboxState({ needsUnlock: true });

    renderChat({ keyStatus: keyStatus() });

    expect(
      await screen.findByText(/Unlock this device to send messages\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Unlock' })).toHaveAttribute(
      'href',
      '/unlock',
    );
    expect(window.location.pathname).not.toBe('/unlock');
  });
});
