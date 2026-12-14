// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeysResponse } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';

import { ApiClientError } from '../api/transport';
import { KeyMaterialError } from '../keys/material';
import type { KeyService } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { renderWithApp } from '../test/app-context';
import { UnlockScreen } from './UnlockScreen';

const mocks = vi.hoisted(() => ({
  getSalt: vi.fn(),
  getKeys: vi.fn(),
  deriveLoginMaterial: vi.fn(),
  openPrivateKeyBundle: vi.fn(),
  setCachedAccountId: vi.fn(),
  hydrate: vi.fn(),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getSalt: mocks.getSalt,
    getKeys: mocks.getKeys,
  };
});

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return {
    ...actual,
    deriveLoginMaterial: mocks.deriveLoginMaterial,
    openPrivateKeyBundle: mocks.openPrivateKeyBundle,
  };
});

vi.mock('../db/key-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/key-store')>();
  return { ...actual, setCachedAccountId: mocks.setCachedAccountId };
});

const wrappingKey = new Uint8Array(32).fill(7);
const privateKeyBundle = new Uint8Array(1216).fill(9);

function keysResponse(): KeysResponse {
  return {
    keyVersion: 1,
    rotationState: 'idle',
    keySuite: KEY_SUITE,
    encPrivateKey: 'enc-private-key',
    seals: [],
  };
}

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

function renderUnlock() {
  return renderWithApp(<UnlockScreen />, {
    session: { account: { id: 1, username: 'alex', role: 'member' } },
    keyService: { hydrate: mocks.hydrate } as unknown as KeyService,
  });
}

beforeEach(() => {
  mocks.getSalt.mockReset();
  mocks.getKeys.mockReset();
  mocks.deriveLoginMaterial.mockReset();
  mocks.openPrivateKeyBundle.mockReset();
  mocks.setCachedAccountId.mockReset();
  mocks.hydrate.mockReset();

  mocks.getSalt.mockResolvedValue({ salt: 'salt-value' });
  mocks.deriveLoginMaterial.mockResolvedValue({
    authKey: 'auth-key-value',
    wrappingKey,
  });
  mocks.getKeys.mockResolvedValue(keysResponse());
  mocks.openPrivateKeyBundle.mockResolvedValue(privateKeyBundle);
  mocks.setCachedAccountId.mockResolvedValue(undefined);
  mocks.hydrate.mockResolvedValue(keyStatus());

  window.history.replaceState(null, '', '/unlock');
});

async function submit(
  user: ReturnType<typeof userEvent.setup>,
  password = 'correct horse battery',
): Promise<void> {
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Unlock' }));
}

describe('UnlockScreen', () => {
  it('asks for only a password', () => {
    renderUnlock();

    expect(
      screen.getByText('Enter your password to unlock this device.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.queryByLabelText(/code/i)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/version/i);
  });

  it('shows a generic error for a wrong password and stays on the screen', async () => {
    const user = userEvent.setup();
    mocks.openPrivateKeyBundle.mockRejectedValueOnce(
      new KeyMaterialError('decrypt_failed'),
    );

    renderUnlock();
    await submit(user, 'wrong horse battery');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Password is incorrect.',
    );
    expect(window.location.pathname).toBe('/unlock');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it('unwraps the bundle, opens the seals, and lands on chat', async () => {
    const user = userEvent.setup();
    const status = keyStatus();
    mocks.hydrate.mockResolvedValueOnce(status);
    const result = renderUnlock();

    await submit(user);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });

    expect(mocks.getSalt).toHaveBeenCalledWith('alex');
    expect(mocks.getKeys).toHaveBeenCalledTimes(1);
    expect(mocks.setCachedAccountId).toHaveBeenCalledWith(1);
    expect(mocks.hydrate).toHaveBeenCalledWith(privateKeyBundle);
    expect(result.context.setKeyMaterial).toHaveBeenCalledWith({
      wrappingKey,
      privateKeyBundle,
    });
    expect(result.context.setKeyStatus).toHaveBeenCalledWith(status);
  });

  it('sends an account with no grant yet to the waiting screen', async () => {
    const user = userEvent.setup();
    mocks.hydrate.mockResolvedValueOnce(
      keyStatus({ keyVersion: 0, hasKeys: false, needsUnlock: false }),
    );

    renderUnlock();
    await submit(user);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/waiting');
    });
  });

  it('stays put when the opened bundle cannot open the seals', async () => {
    const user = userEvent.setup();
    mocks.hydrate.mockResolvedValueOnce(
      keyStatus({ keyVersion: 0, hasKeys: false, needsUnlock: true }),
    );
    const result = renderUnlock();

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This device could not be unlocked. Try again.',
    );
    expect(window.location.pathname).toBe('/unlock');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(result.context.setKeyMaterial).not.toHaveBeenCalled();
  });

  it('signs out and returns to login when the session has expired', async () => {
    const user = userEvent.setup();
    mocks.getKeys.mockRejectedValueOnce(
      new ApiClientError('api', 'unauthorized'),
    );
    const result = renderUnlock();

    await submit(user);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/login');
    });
    expect(result.context.setSession).toHaveBeenCalledWith(null);
    expect(mocks.hydrate).not.toHaveBeenCalled();
  });

  it('redirects straight to chat when material is already in memory', async () => {
    renderWithApp(<UnlockScreen />, {
      session: { account: { id: 1, username: 'alex', role: 'member' } },
      keyMaterial: { wrappingKey, privateKeyBundle },
      keyStatus: keyStatus(),
      keyService: { hydrate: mocks.hydrate } as unknown as KeyService,
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });
});
