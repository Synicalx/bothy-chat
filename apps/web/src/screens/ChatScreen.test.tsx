import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_HIDDEN_MS } from '@bothy/shared/config';

import type { KeyService } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { renderWithApp } from '../test/app-context';
import type { AppContextValue } from '../state/app';
import { ChatScreen } from './ChatScreen';

const mocks = vi.hoisted(() => ({
  hydrate: vi.fn(),
  maintain: vi.fn(),
  bootstrapFirstKey: vi.fn(),
  setCachedAccountId: vi.fn(),
  getMembers: vi.fn(),
}));

vi.mock('../keys/bootstrap', () => ({
  bootstrapFirstKey: mocks.bootstrapFirstKey,
}));

vi.mock('../db/key-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/key-store')>();
  return { ...actual, setCachedAccountId: mocks.setCachedAccountId };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, getMembers: mocks.getMembers };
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
  mocks.getMembers.mockReset();

  mocks.hydrate.mockResolvedValue(keyStatus());
  mocks.maintain.mockResolvedValue(keyStatus());
  mocks.bootstrapFirstKey.mockResolvedValue(new Uint8Array(32).fill(3));
  mocks.setCachedAccountId.mockResolvedValue(undefined);
  mocks.getMembers.mockResolvedValue({ members: [] });

  window.history.replaceState(null, '', '/chat');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ChatScreen', () => {
  it('hydrates cached keys after a session-only reload and renders the shell', async () => {
    const status = keyStatus();
    mocks.hydrate.mockResolvedValue(status);
    const result = renderChat({
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    });

    expect(
      await screen.findByText(/Channels and messages arrive in the next milestone\./),
    ).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: "You're signed in" })).toBeInTheDocument();
    expect(
      screen.getByText((_, element) => {
        return (
          element?.tagName === 'P' &&
          element.textContent === "You're signed in as alex."
        );
      }),
    ).toBeInTheDocument();
    expect(mocks.hydrate).toHaveBeenCalledWith(null);
    expect(result.context.setKeyStatus).toHaveBeenCalledWith(status);
    expect(window.location.pathname).toBe('/chat');
    expect(document.body.textContent).not.toMatch(/version/i);
    expect(document.body.textContent).not.toMatch(/key/i);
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
});
