import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';

import type { LocalExport } from '../export/export';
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
  buildLocalExport: vi.fn(),
  downloadLocalExport: vi.fn(),
  clearLocalData: vi.fn(),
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

vi.mock('../export/export', () => ({
  buildLocalExport: mocks.buildLocalExport,
  downloadLocalExport: mocks.downloadLocalExport,
}));

vi.mock('../db/clear', () => ({
  clearLocalData: mocks.clearLocalData,
}));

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

function fakeExport(): LocalExport {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-11T10:20:30.000Z',
    serverName: 'Example Chat',
    username: 'alex',
    channels: [],
    members: [],
    messages: [],
    readState: [],
    media: [],
  };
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
  mocks.buildLocalExport.mockReset();
  mocks.downloadLocalExport.mockReset();
  mocks.clearLocalData.mockReset();

  mocks.getPushSubscription.mockResolvedValue(null);
  mocks.subscribeToPush.mockResolvedValue(fakeSubscription());
  mocks.unsubscribeFromPush.mockResolvedValue(undefined);
  mocks.isPushSupported.mockReturnValue(true);
  mocks.isIos.mockReturnValue(false);
  mocks.isStandalone.mockReturnValue(false);
  mocks.buildLocalExport.mockResolvedValue(fakeExport());
  mocks.downloadLocalExport.mockReturnValue(undefined);
  mocks.clearLocalData.mockResolvedValue(undefined);
});

describe('SettingsScreen account section', () => {
  it('shows the server, username, and role', () => {
    renderSettings();

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByText('Example Chat').length).toBeGreaterThan(0);
    expect(screen.getByText('alex')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.queryByText(/Bothy/)).not.toBeInTheDocument();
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

describe('SettingsScreen export', () => {
  it('warns that the file is unencrypted and waits for confirmation', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    expect(within(dialog).getByText(/not encrypted/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/cached media file/i)).toBeInTheDocument();
    expect(mocks.buildLocalExport).not.toHaveBeenCalled();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.buildLocalExport).not.toHaveBeenCalled();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });

  it('builds and downloads the export after confirmation', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(
      within(dialog).getByRole('button', { name: 'Download export' }),
    );

    await waitFor(() =>
      expect(mocks.buildLocalExport).toHaveBeenCalledWith({
        serverName: 'Example Chat',
        username: 'alex',
      }),
    );
    expect(mocks.downloadLocalExport).toHaveBeenCalledTimes(1);
    expect(mocks.downloadLocalExport.mock.calls[0]?.[0]).toMatchObject({
      schemaVersion: 1,
      username: 'alex',
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      screen.getByText(/export downloaded\. the file is not encrypted/i),
    ).toBeInTheDocument();
  });

  it('shows a safe error and keeps the dialog open when the build fails', async () => {
    const user = userEvent.setup();
    mocks.buildLocalExport.mockRejectedValue(new Error('quota exceeded'));
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(
      within(dialog).getByRole('button', { name: 'Download export' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not create the export/i,
    );
    expect(
      screen.getByRole('dialog', { name: 'Export this device?' }),
    ).toBeInTheDocument();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });
});

describe('SettingsScreen clear this device', () => {
  it('requires confirmation before clearing or logging out', async () => {
    const user = userEvent.setup();
    const { context } = renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );

    expect(
      screen.getByRole('dialog', { name: 'Log out and clear this device?' }),
    ).toBeInTheDocument();
    expect(mocks.unsubscribeFromPush).not.toHaveBeenCalled();
    expect(mocks.clearLocalData).not.toHaveBeenCalled();
    expect(context.logout).not.toHaveBeenCalled();
  });

  it('unsubscribes push, clears local data, then logs out', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    await waitFor(() => expect(mocks.clearLocalData).toHaveBeenCalledTimes(1));
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribeFromPush.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.clearLocalData.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.clearLocalData.mock.invocationCallOrder[0]).toBeLessThan(
      logout.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('still clears and logs out when the push unsubscribe fails', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    const setFlash = vi.fn();
    mocks.unsubscribeFromPush.mockRejectedValue(
      new PushClientError('server_failed'),
    );
    renderSettings({ logout, setFlash });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(mocks.clearLocalData).toHaveBeenCalledTimes(1);
    expect(setFlash).toHaveBeenCalledWith(
      expect.stringMatching(/notifications could not be turned off/i),
    );
  });

  it('leaves data intact when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.unsubscribeFromPush).not.toHaveBeenCalled();
    expect(mocks.clearLocalData).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  it('shows a safe error and does not log out when clearing fails', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    mocks.clearLocalData.mockRejectedValue(new Error('database blocked'));
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not clear this device/i,
    );
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(logout).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Log out and clear this device?' }),
    ).toBeInTheDocument();
  });

  it('reports a safe message when logout fails after clearing', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => {
      throw new Error('network down');
    });
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /this device was cleared, but signing out failed/i,
    );
    expect(mocks.clearLocalData).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
