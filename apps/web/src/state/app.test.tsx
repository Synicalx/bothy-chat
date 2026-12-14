// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeysResponse } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';

import type { PublicAccount } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { clearKeyCache, getCachedAccountId } from '../db/key-store';
import { AppProvider, useApp, type AppContextValue } from './app';
import { testConfig } from '../test/app-context';

const mocks = vi.hoisted(() => ({
  fetchPublicConfig: vi.fn(),
  getSetupStatus: vi.fn(),
  getSession: vi.fn(),
  getKeys: vi.fn(),
  getKeysPending: vi.fn(),
  rotateKeys: vi.fn(),
  postLogout: vi.fn(),
  openPrivateKeyBundle: vi.fn(),
  generateServerKey: vi.fn(),
  sealForAccount: vi.fn(),
  openServerKey: vi.fn(),
}));

vi.mock('../api/config', () => ({
  fetchPublicConfig: mocks.fetchPublicConfig,
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getSetupStatus: mocks.getSetupStatus,
    getSession: mocks.getSession,
    getKeys: mocks.getKeys,
    getKeysPending: mocks.getKeysPending,
    rotateKeys: mocks.rotateKeys,
    postLogout: mocks.postLogout,
  };
});

vi.mock('../keys/material', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../keys/material')>();
  return {
    ...actual,
    openPrivateKeyBundle: mocks.openPrivateKeyBundle,
    generateServerKey: mocks.generateServerKey,
    sealForAccount: mocks.sealForAccount,
    openServerKey: mocks.openServerKey,
  };
});

const admin: PublicAccount = { id: 1, username: 'alex', role: 'admin' };
const member: PublicAccount = { id: 2, username: 'sam', role: 'member' };
const wrappingKey = new Uint8Array(32).fill(5);
const privateBundle = new Uint8Array(1216).fill(9);

function emptyKeys(): KeysResponse {
  return {
    keyVersion: 0,
    rotationState: 'idle',
    keySuite: KEY_SUITE,
    encPrivateKey: 'enc-private-key',
    seals: [],
  };
}

function bootstrappedKeys(): KeysResponse {
  return {
    keyVersion: 1,
    rotationState: 'idle',
    keySuite: KEY_SUITE,
    encPrivateKey: 'enc-private-key',
    seals: [{ keyVersion: 1, sealedKey: 'sealed-key' }],
  };
}

function Probe({
  run,
}: {
  readonly run: (value: AppContextValue) => Promise<void>;
}) {
  const value = useApp();

  return (
    <>
      <p>{value.session?.account.username ?? 'signed out'}</p>
      <p>{value.setupRequired ? 'setup required' : 'setup closed'}</p>
      <button
        type="button"
        onClick={() => {
          void run(value);
        }}
      >
        run
      </button>
    </>
  );
}

async function renderProbe(
  run: (value: AppContextValue) => Promise<void>,
): Promise<void> {
  render(
    <AppProvider>
      <Probe run={run} />
    </AppProvider>,
  );
  await screen.findByRole('button', { name: 'run' });
}

beforeEach(async () => {
  await clearKeyCache();

  mocks.fetchPublicConfig.mockReset();
  mocks.getSetupStatus.mockReset();
  mocks.getSession.mockReset();
  mocks.getKeys.mockReset();
  mocks.getKeysPending.mockReset();
  mocks.rotateKeys.mockReset();
  mocks.postLogout.mockReset();
  mocks.openPrivateKeyBundle.mockReset();
  mocks.generateServerKey.mockReset();
  mocks.sealForAccount.mockReset();
  mocks.openServerKey.mockReset();

  mocks.fetchPublicConfig.mockResolvedValue({ ...testConfig, setupRequired: false });
  mocks.getSetupStatus.mockResolvedValue({ required: false });
  mocks.getSession.mockRejectedValue(
    new ApiClientError('api', 'unauthorized'),
  );
  mocks.getKeys.mockResolvedValue(emptyKeys());
  mocks.getKeysPending.mockResolvedValue({
    keyVersion: 0,
    members: [
      {
        id: 1,
        publicKey: 'member-public-key',
        keySuite: KEY_SUITE,
        missingVersions: [],
      },
    ],
  });
  mocks.rotateKeys.mockResolvedValue({
    keyVersion: 1,
    rotationState: 'idle',
  });
  mocks.postLogout.mockResolvedValue(undefined);
  mocks.openPrivateKeyBundle.mockResolvedValue(privateBundle);
  mocks.generateServerKey.mockReturnValue(new Uint8Array(32).fill(3));
  mocks.sealForAccount.mockResolvedValue('sealed-key');
  mocks.openServerKey.mockResolvedValue(new Uint8Array(32));

  window.history.replaceState(null, '', '/');
});

describe('boot', () => {
  it('uses config.setupRequired and does not spend the /api/setup rate limit', async () => {
    mocks.fetchPublicConfig.mockResolvedValue({ ...testConfig, setupRequired: true });

    await renderProbe(async () => {});

    expect(await screen.findByText('setup required')).toBeInTheDocument();
    expect(mocks.getSetupStatus).not.toHaveBeenCalled();
  });
});

describe('completeLogin', () => {
  it('bootstraps version 1 for the first admin and routes to chat', async () => {
    mocks.getKeys.mockResolvedValue(bootstrappedKeys());
    const user = userEvent.setup();

    await renderProbe(async (value) => {
      await value.completeLogin(admin, emptyKeys(), wrappingKey);
    });

    await user.click(screen.getByRole('button', { name: 'run' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });

    expect(mocks.getKeysPending).toHaveBeenCalledTimes(1);
    expect(mocks.generateServerKey).toHaveBeenCalledTimes(1);
    expect(mocks.sealForAccount).toHaveBeenCalledWith({
      serverKey: new Uint8Array(32).fill(3),
      publicKeyBase64: 'member-public-key',
      keyVersion: 1,
      accountId: 1,
    });
    expect(mocks.rotateKeys).toHaveBeenCalledWith(0, 1, [
      { accountId: 1, sealedKey: 'sealed-key' },
    ]);
    expect(await getCachedAccountId()).toBe(1);
    expect(await screen.findByText('alex')).toBeInTheDocument();
  });

  it('sends a member with no key yet to waiting without rotating', async () => {
    const user = userEvent.setup();

    await renderProbe(async (value) => {
      await value.completeLogin(member, emptyKeys(), wrappingKey);
    });

    await user.click(screen.getByRole('button', { name: 'run' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/waiting');
    });

    expect(mocks.rotateKeys).not.toHaveBeenCalled();
    expect(mocks.getKeysPending).not.toHaveBeenCalled();
    expect(await screen.findByText('sam')).toBeInTheDocument();
  });

  it('opens existing seals on a normal login', async () => {
    mocks.getKeys.mockResolvedValue(bootstrappedKeys());
    const user = userEvent.setup();

    await renderProbe(async (value) => {
      await value.completeLogin(admin, bootstrappedKeys(), wrappingKey);
    });

    await user.click(screen.getByRole('button', { name: 'run' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });

    expect(mocks.rotateKeys).not.toHaveBeenCalled();
    expect(mocks.openServerKey).toHaveBeenCalledWith({
      sealedKeyBase64: 'sealed-key',
      privateKeyBundle: privateBundle,
      keyVersion: 1,
      accountId: 1,
    });
  });
});
