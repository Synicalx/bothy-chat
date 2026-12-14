// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientError } from '../api/transport';
import { renderWithApp } from '../test/app-context';
import { SetupScreen } from './SetupScreen';

const mocks = vi.hoisted(() => ({
  createAccountMaterial: vi.fn(),
  postSetupAccount: vi.fn(),
}));

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return { ...actual, createAccountMaterial: mocks.createAccountMaterial };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return { ...actual, postSetupAccount: mocks.postSetupAccount };
});

vi.mock('qrcode', () => ({
  default: {
    toString: vi.fn(async () => '<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  },
}));

const material = {
  salt: 'salt-value',
  authKey: 'auth-key-value',
  publicKey: 'public-key-value',
  encPrivateKey: 'enc-private-key-value',
  totpSecret: 'UNUSED-MATERIAL-SECRET',
  privateKeyBundle: new Uint8Array(32),
  wrappingKey: new Uint8Array(32),
};

beforeEach(() => {
  mocks.createAccountMaterial.mockReset();
  mocks.postSetupAccount.mockReset();
  mocks.createAccountMaterial.mockResolvedValue(material);
  mocks.postSetupAccount.mockResolvedValue({
    id: 1,
    username: 'alice',
    role: 'admin',
  });
  window.history.replaceState(null, '', '/setup');
});

async function fillAccountStep(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText('Setup token'), 'setup-token');
  await user.type(screen.getByLabelText('Username'), 'Alice');
  await user.type(screen.getByLabelText('Password'), 'correct horse battery');
  await user.type(screen.getByLabelText('Confirm password'), 'correct horse battery');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

describe('SetupScreen', () => {
  it('creates the first account with the generated authenticator secret', async () => {
    const user = userEvent.setup();
    const { context } = renderWithApp(<SetupScreen />, { setupRequired: true });

    await fillAccountStep(user);

    expect(
      await screen.findByRole('heading', { name: 'Set up your authenticator' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/key version/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(mocks.postSetupAccount).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createAccountMaterial).toHaveBeenCalledWith(
      'correct horse battery',
    );

    const call = mocks.postSetupAccount.mock.calls[0];
    expect(call).toBeDefined();
    const [payload, token] = call as [
      Record<string, string>,
      string,
    ];

    expect(payload).toMatchObject({
      username: 'alice',
      salt: 'salt-value',
      authKey: 'auth-key-value',
      publicKey: 'public-key-value',
      encPrivateKey: 'enc-private-key-value',
      totpCode: '123456',
    });
    expect(payload.totpSecret).toMatch(/^[A-Z2-7]{32}$/);
    expect(payload.totpSecret).not.toBe(material.totpSecret);
    expect(token).toBe('setup-token');

    expect(context.setFlash).toHaveBeenCalledWith(
      'Account created. Sign in with a fresh code.',
    );
    expect(window.location.pathname).toBe('/login');
  });

  it('validates the password floor and mismatch locally', async () => {
    const user = userEvent.setup();
    renderWithApp(<SetupScreen />, { setupRequired: true });

    await user.type(screen.getByLabelText('Setup token'), 'setup-token');
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.type(screen.getByLabelText('Confirm password'), 'different');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(
      screen.getByText(/password must be at least 12 characters/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/passwords do not match/i)).toBeInTheDocument();
    expect(mocks.createAccountMaterial).not.toHaveBeenCalled();
  });

  it('shows the closed state when setup_closed is returned', async () => {
    const user = userEvent.setup();
    mocks.postSetupAccount.mockRejectedValueOnce(
      new ApiClientError('api', 'setup_closed'),
    );

    renderWithApp(<SetupScreen />, { setupRequired: true });

    await fillAccountStep(user);
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByRole('heading', { name: 'Setup already complete' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login',
    );
  });

  it('shows the closed state when setup is no longer required', () => {
    renderWithApp(<SetupScreen />, { setupRequired: false });

    expect(
      screen.getByRole('heading', { name: 'Setup already complete' }),
    ).toBeInTheDocument();
  });

  it('maps an invalid code to a generic message', async () => {
    const user = userEvent.setup();
    mocks.postSetupAccount.mockRejectedValueOnce(
      new ApiClientError('api', 'invalid_credentials'),
    );

    renderWithApp(<SetupScreen />, { setupRequired: true });

    await fillAccountStep(user);
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText('Code is incorrect.')).toBeInTheDocument();
  });
});
