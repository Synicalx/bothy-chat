// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientError } from '../api/transport';
import { renderWithApp, testConfig } from '../test/app-context';
import { JoinScreen } from './JoinScreen';

const mocks = vi.hoisted(() => ({
  createAccountMaterial: vi.fn(),
  postInviteValidate: vi.fn(),
  postRegister: vi.fn(),
}));

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return { ...actual, createAccountMaterial: mocks.createAccountMaterial };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    postInviteValidate: mocks.postInviteValidate,
    postRegister: mocks.postRegister,
  };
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

const WAITING_COPY =
  'A member needs to let you in before you can read messages. This usually takes a moment.';

beforeEach(() => {
  mocks.createAccountMaterial.mockReset();
  mocks.postInviteValidate.mockReset();
  mocks.postRegister.mockReset();
  mocks.createAccountMaterial.mockResolvedValue(material);
  mocks.postInviteValidate.mockResolvedValue({
    valid: true,
    expiresAt: '2026-12-18T00:00:00Z',
  });
  mocks.postRegister.mockResolvedValue({
    id: 2,
    username: 'sam',
    role: 'member',
  });
  window.history.replaceState(null, '', '/join');
});

describe('JoinScreen', () => {
  it('reads and strips the fragment, then registers with the invite code', async () => {
    window.history.replaceState(null, '', '/join#invite-code-123');
    const user = userEvent.setup();
    const { context } = renderWithApp(<JoinScreen />, {
      setupRequired: false,
      config: { ...testConfig, joinEnabled: false },
    });

    expect(window.location.pathname).toBe('/join');
    expect(window.location.hash).toBe('');
    expect(
      await screen.findByText(WAITING_COPY),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/key ?version/i);
    expect(mocks.postInviteValidate).toHaveBeenCalledWith('invite-code-123');

    await user.type(screen.getByLabelText('Username'), 'Sam');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.type(screen.getByLabelText('Confirm password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await user.type(await screen.findByLabelText('6-digit code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(mocks.postRegister).toHaveBeenCalledTimes(1);
    });

    const call = mocks.postRegister.mock.calls[0];
    expect(call).toBeDefined();
    const [payload] = call as [Record<string, string>];

    expect(payload).toMatchObject({
      inviteCode: 'invite-code-123',
      username: 'sam',
      totpCode: '654321',
    });
    expect(context.setFlash).toHaveBeenCalledWith(
      'Account created. Sign in with a fresh code.',
    );
    expect(window.location.pathname).toBe('/login');
  });

  it('reports that joining is closed when there is no code and no active invite', async () => {
    renderWithApp(<JoinScreen />, {
      setupRequired: false,
      config: { ...testConfig, joinEnabled: false },
    });

    expect(
      await screen.findByRole('heading', { name: 'Joining is closed' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No active invite. Ask an admin for an invite link.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(mocks.postInviteValidate).not.toHaveBeenCalled();
  });

  it('reports a missing invite code while invites are active', async () => {
    renderWithApp(<JoinScreen />, {
      setupRequired: false,
      config: { ...testConfig, joinEnabled: true },
    });

    expect(
      await screen.findByRole('heading', { name: 'Invite link missing' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This invite link is missing its code.')).toBeInTheDocument();
    expect(mocks.postInviteValidate).not.toHaveBeenCalled();
  });

  it('reports an invalid invite generically', async () => {
    window.history.replaceState(null, '', '/join#used-code');
    mocks.postInviteValidate.mockRejectedValueOnce(
      new ApiClientError('api', 'invite_invalid'),
    );

    renderWithApp(<JoinScreen />, {
      setupRequired: false,
      config: { ...testConfig, joinEnabled: false },
    });

    expect(
      await screen.findByRole('heading', { name: 'Invite no longer valid' }),
    ).toBeInTheDocument();
    expect(screen.getByText('This invite is no longer valid.')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('offers a retry when validation cannot reach the server', async () => {
    window.history.replaceState(null, '', '/join#some-code');
    mocks.postInviteValidate
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        valid: true,
        expiresAt: '2026-12-18T00:00:00Z',
      });

    const user = userEvent.setup();
    renderWithApp(<JoinScreen />, { setupRequired: false });

    expect(
      await screen.findByText("We couldn't reach the server. Try again."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(WAITING_COPY)).toBeInTheDocument();
    expect(mocks.postInviteValidate).toHaveBeenCalledTimes(2);
  });
});
