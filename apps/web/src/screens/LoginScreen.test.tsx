// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEY_SUITE } from '@bothy/shared/config';
import type { KeysResponse } from '@bothy/shared';

import { ApiClientError } from '../api/transport';
import { renderWithApp } from '../test/app-context';
import { LoginScreen } from './LoginScreen';

const mocks = vi.hoisted(() => ({
  deriveLoginMaterial: vi.fn(),
  getSalt: vi.fn(),
  getKeys: vi.fn(),
  postLoginPassword: vi.fn(),
  postLoginTotp: vi.fn(),
  completeLogin: vi.fn(),
}));

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return { ...actual, deriveLoginMaterial: mocks.deriveLoginMaterial };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getSalt: mocks.getSalt,
    getKeys: mocks.getKeys,
    postLoginPassword: mocks.postLoginPassword,
    postLoginTotp: mocks.postLoginTotp,
  };
});

const account = { id: 1, username: 'alex', role: 'admin' as const };
const keys: KeysResponse = {
  keyVersion: 1,
  rotationState: 'idle',
  keySuite: KEY_SUITE,
  encPrivateKey: 'enc-private-key',
  seals: [],
};
const wrappingKey = new Uint8Array(32).fill(7);

beforeEach(() => {
  mocks.deriveLoginMaterial.mockReset();
  mocks.getSalt.mockReset();
  mocks.getKeys.mockReset();
  mocks.postLoginPassword.mockReset();
  mocks.postLoginTotp.mockReset();
  mocks.completeLogin.mockReset();

  mocks.getSalt.mockResolvedValue({ salt: 'salt-value' });
  mocks.deriveLoginMaterial.mockResolvedValue({
    authKey: 'auth-key-value',
    wrappingKey,
  });
  mocks.postLoginPassword.mockResolvedValue({
    pendingToken: 'pending-token',
    totpRequired: true,
  });
  mocks.postLoginTotp.mockResolvedValue({ account });
  mocks.getKeys.mockResolvedValue(keys);
  mocks.completeLogin.mockResolvedValue(undefined);
  window.history.replaceState(null, '', '/login');
});

async function submitPassword(
  user: ReturnType<typeof userEvent.setup>,
  username = 'Alex',
  password = 'correct horse battery',
): Promise<void> {
  await user.type(screen.getByLabelText('Username'), username);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginScreen', () => {
  it('derives the auth key, then finishes TOTP login and hands off keys', async () => {
    const user = userEvent.setup();
    renderWithApp(<LoginScreen />, {
      setupRequired: false,
      completeLogin: mocks.completeLogin,
    });

    expect(document.body.textContent).not.toMatch(/key ?version/i);

    await submitPassword(user);

    expect(
      await screen.findByRole('heading', { name: 'Enter your code' }),
    ).toBeInTheDocument();
    expect(mocks.deriveLoginMaterial).toHaveBeenCalledWith(
      'correct horse battery',
      'salt-value',
    );
    expect(mocks.postLoginPassword).toHaveBeenCalledWith('alex', 'auth-key-value');

    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(mocks.completeLogin).toHaveBeenCalledTimes(1);
    });
    expect(mocks.postLoginTotp).toHaveBeenCalledWith('pending-token', '123456');
    expect(mocks.getKeys).toHaveBeenCalledTimes(1);
    expect(mocks.completeLogin).toHaveBeenCalledWith(account, keys, wrappingKey);
  });

  it('shows a generic error for bad credentials and keeps the password step', async () => {
    const user = userEvent.setup();
    mocks.postLoginPassword.mockRejectedValueOnce(
      new ApiClientError('api', 'invalid_credentials'),
    );

    renderWithApp(<LoginScreen />, {
      setupRequired: false,
      completeLogin: mocks.completeLogin,
    });

    await submitPassword(user, 'nobody', 'wrong password');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Username or password is incorrect.',
    );
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.queryByLabelText('6-digit code')).not.toBeInTheDocument();
    expect(mocks.completeLogin).not.toHaveBeenCalled();
  });

  it('returns to the password step when the pending login expires', async () => {
    const user = userEvent.setup();
    mocks.postLoginTotp.mockRejectedValueOnce(
      new ApiClientError('api', 'pending_expired'),
    );

    renderWithApp(<LoginScreen />, {
      setupRequired: false,
      completeLogin: mocks.completeLogin,
    });

    await submitPassword(user);
    await user.type(await screen.findByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Login expired. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(mocks.completeLogin).not.toHaveBeenCalled();
  });

  it('shows a rate-limit message without a retry number', async () => {
    const user = userEvent.setup();
    mocks.postLoginPassword.mockRejectedValueOnce(
      new ApiClientError('api', 'rate_limited'),
    );

    renderWithApp(<LoginScreen />, {
      setupRequired: false,
      completeLogin: mocks.completeLogin,
    });

    await submitPassword(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again shortly.',
    );
  });
});
