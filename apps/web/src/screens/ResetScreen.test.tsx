// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientError } from '../api/transport';
import { renderWithApp } from '../test/app-context';
import { ResetScreen } from './ResetScreen';

const mocks = vi.hoisted(() => ({
  createAccountMaterial: vi.fn(),
  postResetValidate: vi.fn(),
  postReset: vi.fn(),
  clearKeyCache: vi.fn(),
}));

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return { ...actual, createAccountMaterial: mocks.createAccountMaterial };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    postResetValidate: mocks.postResetValidate,
    postReset: mocks.postReset,
  };
});

vi.mock('../db/key-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/key-store')>();
  return { ...actual, clearKeyCache: mocks.clearKeyCache };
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
  mocks.postResetValidate.mockReset();
  mocks.postReset.mockReset();
  mocks.clearKeyCache.mockReset();
  mocks.createAccountMaterial.mockResolvedValue(material);
  mocks.postResetValidate.mockResolvedValue({
    valid: true,
    username: 'sam',
    expiresAt: '2026-12-18T00:00:00Z',
  });
  mocks.postReset.mockResolvedValue(undefined);
  mocks.clearKeyCache.mockResolvedValue(undefined);
  window.history.replaceState(null, '', '/reset');
});

describe('ResetScreen', () => {
  it('reads and strips the fragment, shows the username, and posts the reset', async () => {
    window.history.replaceState(null, '', '/reset#reset-token-123');
    const user = userEvent.setup();
    const { context } = renderWithApp(<ResetScreen />, { setupRequired: false });

    expect(window.location.pathname).toBe('/reset');
    expect(window.location.hash).toBe('');

    const username = await screen.findByLabelText('Username');
    expect(username).toHaveValue('sam');
    expect(username).toHaveAttribute('readonly');
    expect(document.body.textContent).not.toMatch(/key ?version/i);
    expect(mocks.postResetValidate).toHaveBeenCalledWith('reset-token-123');
    expect(
      screen.getByText(
        /this reset replaces your password and authenticator/i,
      ),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Password'), 'a new long password');
    await user.type(
      screen.getByLabelText('Confirm password'),
      'a new long password',
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await user.type(await screen.findByLabelText('6-digit code'), '112233');
    await user.click(
      screen.getByRole('button', {
        name: 'Reset password and authenticator',
      }),
    );

    await waitFor(() => {
      expect(mocks.postReset).toHaveBeenCalledTimes(1);
    });

    const call = mocks.postReset.mock.calls[0];
    expect(call).toBeDefined();
    const [payload] = call as [Record<string, string>];
    expect(payload).toMatchObject({
      token: 'reset-token-123',
      salt: 'salt-value',
      authKey: 'auth-key-value',
      publicKey: 'public-key-value',
      encPrivateKey: 'enc-private-key-value',
      totpCode: '112233',
    });
    expect(payload.totpSecret).toMatch(/^[A-Z2-7]{32}$/);

    expect(mocks.clearKeyCache).toHaveBeenCalledTimes(1);
    expect(context.setFlash).toHaveBeenCalledWith(
      'Password and authenticator replaced. Sign in.',
    );
    expect(window.location.pathname).toBe('/login');
  });

  it('reports an invalid reset link', async () => {
    window.history.replaceState(null, '', '/reset#expired-token');
    mocks.postResetValidate.mockRejectedValueOnce(
      new ApiClientError('api', 'reset_invalid'),
    );

    renderWithApp(<ResetScreen />, { setupRequired: false });

    expect(
      await screen.findByRole('heading', { name: 'Reset link no longer valid' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This reset link is no longer valid.')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('reports a missing reset token without calling the server', async () => {
    renderWithApp(<ResetScreen />, { setupRequired: false });

    expect(
      await screen.findByRole('heading', { name: 'Reset link missing' }),
    ).toBeInTheDocument();
    expect(mocks.postResetValidate).not.toHaveBeenCalled();
  });
});
