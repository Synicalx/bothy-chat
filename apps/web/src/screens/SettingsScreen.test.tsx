import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';

import { PushClientError } from '../push/push';
import { renderWithApp, testConfig } from '../test/app-context';
import { SettingsScreen } from './SettingsScreen';

const mocks = vi.hoisted(() => ({
  getPushSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
  unsubscribeFromPush: vi.fn(),
  isPushSupported: vi.fn(),
  isIos: vi.fn(),
  isStandalone: vi.fn(),
}));

vi.mock('../push/push', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../push/push')>();
  return {
    ...actual,
    getPushSubscription: mocks.getPushSubscription,
    subscribeToPush: mocks.subscribeToPush,
    unsubscribeFromPush: mocks.unsubscribeFromPush,
    isPushSupported: mocks.isPushSupported,
    isIos: mocks.isIos,
    isStandalone: mocks.isStandalone,
  };
});

const VAPID_KEY = 'A'.repeat(87);

function pushConfig(): PublicConfig {
  return {
    ...testConfig,
    pushEnabled: true,
    vapidPublicKey: VAPID_KEY,
  };
}

function fakeSubscription(): PushSubscription {
  return {
    endpoint: 'https://push.example.test/subscription/abc',
  } as unknown as PushSubscription;
}

function renderSettings(
  overrides: Parameters<typeof renderWithApp>[1] = {},
) {
  return renderWithApp(<SettingsScreen />, {
    config: pushConfig(),
    session: {
      account: { id: 7, username: 'alex', role: 'admin' },
    },
    ...overrides,
  });
}

beforeEach(() => {
  mocks.getPushSubscription.mockReset();
  mocks.subscribeToPush.mockReset();
  mocks.unsubscribeFromPush.mockReset();
  mocks.isPushSupported.mockReset();
  mocks.isIos.mockReset();
  mocks.isStandalone.mockReset();

  mocks.getPushSubscription.mockResolvedValue(null);
  mocks.subscribeToPush.mockResolvedValue(fakeSubscription());
  mocks.unsubscribeFromPush.mockResolvedValue(undefined);
  mocks.isPushSupported.mockReturnValue(true);
  mocks.isIos.mockReturnValue(false);
  mocks.isStandalone.mockReturnValue(false);
});

describe('SettingsScreen account section', () => {
  it('shows the server, username, and role', () => {
    renderSettings();

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByText('Example Chat').length).toBeGreaterThan(0);
    expect(screen.getByText('alex')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to chat/i })).toHaveAttribute(
      'href',
      '/chat',
    );
  });

  it('logs out through the app context', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(screen.getByRole('button', { name: 'Log out' }));

    expect(logout).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsScreen notifications', () => {
  it('hides the section when the instance has no push config', () => {
    renderSettings({ config: testConfig });

    expect(
      screen.queryByRole('heading', { name: 'Notifications' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows a sentence instead of a control in an unsupported browser', () => {
    mocks.isPushSupported.mockReturnValue(false);

    renderSettings();

    expect(
      screen.getByText('This browser does not support notifications.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows install instructions on iOS before installation', () => {
    mocks.isIos.mockReturnValue(true);
    mocks.isStandalone.mockReturnValue(false);

    renderSettings();

    expect(
      screen.getByText(/tap share, then add to home screen/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(mocks.getPushSubscription).not.toHaveBeenCalled();
  });

  it('offers the toggle on an installed iOS app', async () => {
    mocks.isIos.mockReturnValue(true);
    mocks.isStandalone.mockReturnValue(true);

    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('subscribes when switched on', async () => {
    const user = userEvent.setup();
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);

    expect(mocks.subscribeToPush).toHaveBeenCalledWith(VAPID_KEY);
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'true'),
    );
    expect(
      screen.getByText('Notifications are on for this device.'),
    ).toBeInTheDocument();
  });

  it('unsubscribes when switched off', async () => {
    const user = userEvent.setup();
    mocks.getPushSubscription.mockResolvedValue(fakeSubscription());
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));

    await user.click(toggle);

    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'false'),
    );
  });

  it('shows a safe error when permission is denied', async () => {
    const user = userEvent.setup();
    mocks.subscribeToPush.mockRejectedValue(
      new PushClientError('permission_denied'),
    );
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /allow them in your browser settings/i,
    );
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});
