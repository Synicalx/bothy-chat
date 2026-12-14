// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAITING_ASK_MEMBER_MS, POLL_INTERVAL_PENDING_KEY_MS } from '@bothy/shared/config';

import { ApiClientError } from '../api/transport';
import type { KeyService } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { renderWithApp } from '../test/app-context';
import { WaitingScreen } from './WaitingScreen';

const mocks = vi.hoisted(() => ({
  getMembers: vi.fn(),
  waitForGrant: vi.fn(),
}));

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

function neverResolves(): Promise<KeyStatus> {
  return new Promise<KeyStatus>(() => undefined);
}

function renderWaiting() {
  return renderWithApp(<WaitingScreen />, {
    session: { account: { id: 1, username: 'alex', role: 'admin' } },
    keyMaterial: { wrappingKey: null, privateKeyBundle },
    keyService: { waitForGrant: mocks.waitForGrant } as unknown as KeyService,
  });
}

beforeEach(() => {
  mocks.getMembers.mockReset();
  mocks.waitForGrant.mockReset();

  mocks.getMembers.mockResolvedValue({
    members: [
      {
        id: 1,
        username: 'alex',
        role: 'admin',
        avatarMediaId: null,
        status: 'active',
      },
      {
        id: 2,
        username: 'sam',
        role: 'member',
        avatarMediaId: null,
        status: 'disabled',
      },
    ],
  });
  mocks.waitForGrant.mockReturnValue(neverResolves());

  window.history.replaceState(null, '', '/waiting');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('WaitingScreen', () => {
  it('shows the quiet copy and a dimmed member list', async () => {
    renderWaiting();

    expect(
      screen.getByRole('heading', { name: 'A member needs to let you in.' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /You can close the app\. It will open on next launch once a member has let you in\./,
      ),
    ).toBeInTheDocument();

    expect(await screen.findByText('alex')).toBeInTheDocument();
    expect(screen.getByText('you')).toBeInTheDocument();

    const sam = screen.getByText('sam').closest('li');
    expect(sam).toHaveClass('member-row-disabled');
    expect(sam).toHaveTextContent('removed');

    expect(screen.getByRole('list', { name: 'Members' })).toHaveClass(
      'member-list-dimmed',
    );
    expect(document.body.textContent).not.toMatch(/version/i);
    expect(document.body.textContent).not.toMatch(/key/i);
  });

  it('polls and moves to chat when a grant arrives', async () => {
    const granted = keyStatus();
    mocks.waitForGrant.mockResolvedValue(granted);
    const result = renderWaiting();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });

    expect(mocks.waitForGrant).toHaveBeenCalledWith(
      privateKeyBundle,
      expect.any(Number),
      expect.any(AbortSignal),
    );
    expect(result.context.setKeyStatus).toHaveBeenCalledWith(granted);
  });

  it('asks for the password when a seal exists but no bundle has been opened', async () => {
    mocks.waitForGrant.mockResolvedValue(
      keyStatus({ hasKeys: false, needsUnlock: true }),
    );

    renderWaiting();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/unlock');
    });
  });

  it('adds the ask-a-member line after a minute', async () => {
    vi.useFakeTimers();
    renderWaiting();

    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.queryByText('Ask a member to open the app.'),
    ).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(WAITING_ASK_MEMBER_MS);
    });

    expect(
      screen.getByText('Ask a member to open the app.'),
    ).toBeInTheDocument();
  });

  it('keeps waiting when a poll has no keys and no seal to open', async () => {
    vi.useFakeTimers();
    mocks.waitForGrant
      .mockResolvedValueOnce(
        keyStatus({ keyVersion: 0, hasKeys: false, needsUnlock: false }),
      )
      .mockReturnValueOnce(neverResolves());

    renderWithApp(<WaitingScreen />, {
      session: { account: { id: 1, username: 'alex', role: 'admin' } },
      keyMaterial: { wrappingKey: null, privateKeyBundle: null },
      keyService: { waitForGrant: mocks.waitForGrant } as unknown as KeyService,
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.waitForGrant).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/waiting');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_PENDING_KEY_MS);
    });

    expect(mocks.waitForGrant).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/waiting');
  });

  it('aborts the poll on unmount', async () => {
    const { unmount } = renderWaiting();

    expect(mocks.waitForGrant).toHaveBeenCalledTimes(1);
    const signal = mocks.waitForGrant.mock.calls[0]?.[2];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(false);

    unmount();

    expect((signal as AbortSignal).aborted).toBe(true);
  });

  it('signs out and returns to login when the session expires', async () => {
    mocks.waitForGrant.mockRejectedValue(
      new ApiClientError('api', 'unauthorized'),
    );
    const result = renderWaiting();

    await waitFor(() => {
      expect(result.context.setSession).toHaveBeenCalledWith(null);
    });
    expect(window.location.pathname).toBe('/login');
  });
});
