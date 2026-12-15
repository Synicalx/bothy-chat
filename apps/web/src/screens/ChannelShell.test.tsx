// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PublicAccount } from '../api/endpoints';
import { testConfig } from '../test/app-context';
import {
  makeChannel,
  makeMember,
  makeMessage,
  makeOutboxItem,
  makeOutboxState,
  makeSyncState,
} from '../test/chat-context';
import {
  ChannelShell,
  type ChannelController,
  type ChannelShellProps,
} from './ChatScreen';

const mocks = vi.hoisted(() => ({
  getMessagesForChannel: vi.fn(),
  markChannelRead: vi.fn(),
  setLastChannelId: vi.fn(),
  getLastChannelId: vi.fn(),
  createChannel: vi.fn(),
  patchChannel: vi.fn(),
  removeOutboxItem: vi.fn(),
  searchGifs: vi.fn(),
}));

vi.mock('../messages/store', () => ({
  getMessagesForChannel: mocks.getMessagesForChannel,
  markChannelRead: mocks.markChannelRead,
  setLastChannelId: mocks.setLastChannelId,
  getLastChannelId: mocks.getLastChannelId,
}));

vi.mock('../messages/outbox', () => ({
  removeOutboxItem: mocks.removeOutboxItem,
}));

vi.mock('../gifs/klipy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gifs/klipy')>();
  return { ...actual, searchGifs: mocks.searchGifs };
});

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    createChannel: mocks.createChannel,
    patchChannel: mocks.patchChannel,
  };
});

const general = makeChannel({ id: 1, name: 'general', position: 0 });
const random = makeChannel({ id: 2, name: 'random', position: 1 });
const old = makeChannel({
  id: 3,
  name: 'old',
  position: 0,
  archivedAt: '2026-12-01T00:00:00Z',
});

const alex = makeMember({ id: 1, username: 'alex' });
const sam = makeMember({ id: 2, username: 'sam', role: 'member' });

const adminAccount: PublicAccount = { id: 1, username: 'alex', role: 'admin' };
const memberAccount: PublicAccount = { id: 1, username: 'alex', role: 'member' };

function makeController(): ChannelController {
  return {
    syncOnce: vi.fn(async () => undefined),
    refreshUnread: vi.fn(async () => undefined),
  };
}

interface RenderOptions extends Partial<ChannelShellProps> {
  readonly controller?: ChannelController;
}

function renderShell(overrides: RenderOptions = {}) {
  const controller = overrides.controller ?? makeController();
  const transport = overrides.transport ?? {
    send: vi.fn(async () => undefined),
  };
  const sender = overrides.sender ?? {
    retry: vi.fn(async () => makeOutboxState()),
    drain: vi.fn(async () => makeOutboxState()),
  };
  const props: ChannelShellProps = {
    config: testConfig,
    account: adminAccount,
    sync: makeSyncState({
      channels: [general, random],
      members: [alex, sam],
      caughtUp: true,
    }),
    controller,
    outbox: makeOutboxState(),
    transport,
    sender,
    canSend: true,
    sendNotice: null,
    onLogout: vi.fn(),
    logoutBusy: false,
    ...overrides,
  };

  return { ...render(<ChannelShell {...props} />), controller, props, transport, sender };
}

beforeEach(() => {
  mocks.getMessagesForChannel.mockResolvedValue([]);
  mocks.markChannelRead.mockResolvedValue(undefined);
  mocks.setLastChannelId.mockResolvedValue(undefined);
  mocks.getLastChannelId.mockResolvedValue(null);
  mocks.createChannel.mockResolvedValue({ id: 9, name: 'new' });
  mocks.patchChannel.mockResolvedValue(undefined);
  mocks.removeOutboxItem.mockResolvedValue(undefined);
  mocks.searchGifs.mockResolvedValue([]);
  window.history.replaceState(null, '', '/chat');
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('ChannelShell routing', () => {
  it('opens the last channel from /chat when it still exists', async () => {
    mocks.getLastChannelId.mockResolvedValue(2);
    renderShell();

    await waitFor(() => {
      expect(window.location.pathname).toBe('/channels/2');
    });
    expect(screen.getByRole('heading', { name: 'random' })).toBeInTheDocument();
  });

  it('falls back to the first active channel by position', async () => {
    renderShell({
      sync: makeSyncState({
        channels: [random, general, old],
        members: [alex],
        caughtUp: true,
      }),
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/channels/1');
    });
    expect(screen.getByRole('heading', { name: 'general' })).toBeInTheDocument();
  });

  it('falls back to an archived channel when nothing is active', async () => {
    renderShell({
      sync: makeSyncState({ channels: [old], members: [alex], caughtUp: true }),
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/channels/3');
    });
    expect(screen.getByText('This channel is archived.')).toBeInTheDocument();
  });

  it('shows an empty state with a create action for admins', () => {
    renderShell({
      sync: makeSyncState({ channels: [], members: [alex], caughtUp: true }),
    });

    expect(screen.getAllByText('No channels yet.').length).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', { name: 'Create the first channel' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/chat');
  });

  it('shows no create action for members', () => {
    renderShell({
      account: memberAccount,
      sync: makeSyncState({ channels: [], members: [alex], caughtUp: true }),
    });

    expect(screen.getAllByText('No channels yet.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /create/i })).not.toBeInTheDocument();
    expect(screen.getByText('Ask an admin to create a channel.')).toBeInTheDocument();
  });

  it('redirects an unknown channel id back to the landing route', async () => {
    window.history.replaceState(null, '', '/channels/99');

    renderShell({
      sync: makeSyncState({ channels: [], members: [alex], caughtUp: true }),
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/chat');
    });
    expect(screen.getAllByText('No channels yet.').length).toBeGreaterThan(0);
  });

  it('renders the selected channel and its messages', async () => {
    window.history.replaceState(null, '', '/channels/2');
    mocks.getMessagesForChannel.mockResolvedValue([
      makeMessage({ seq: 1, channelId: 2, senderId: 2, text: 'hello there' }),
    ]);

    renderShell();

    expect(screen.getByRole('heading', { name: 'random' })).toBeInTheDocument();
    expect(await screen.findByText('hello there')).toBeInTheDocument();
    const log = screen.getByRole('log', { name: 'Messages' });
    expect(within(log).getByText('sam')).toBeInTheDocument();
    expect(mocks.getMessagesForChannel).toHaveBeenCalledWith(2);
  });

  it('switches channels through the router without a reload', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    renderShell();

    expect(screen.getByRole('link', { name: 'general' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await user.click(screen.getByRole('link', { name: 'random' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/channels/2');
    });
    expect(screen.getByRole('heading', { name: 'random' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'random' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(mocks.setLastChannelId).toHaveBeenCalledWith(2);
    expect(mocks.markChannelRead).toHaveBeenCalledWith(2);
  });
});

describe('ChannelShell unread state', () => {
  it('marks an opened channel read and refreshes unread counts', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const controller = makeController();

    renderShell({
      controller,
      sync: makeSyncState({
        channels: [general, random],
        members: [alex],
        unread: new Map([[1, 3]]),
        caughtUp: true,
      }),
    });

    await waitFor(() => {
      expect(mocks.markChannelRead).toHaveBeenCalledWith(1);
    });
    await waitFor(() => {
      expect(controller.refreshUnread).toHaveBeenCalled();
    });
    expect(mocks.setLastChannelId).toHaveBeenCalledWith(1);
    expect(screen.getByRole('link', { name: 'general, 3 unread' })).toBeInTheDocument();
  });

  it('shows unread counts for other channels and none for the open one after a refresh', async () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell({
      sync: makeSyncState({
        channels: [general, random],
        members: [alex],
        unread: new Map([
          [1, 0],
          [2, 4],
        ]),
        caughtUp: true,
      }),
    });

    expect(screen.getByRole('link', { name: 'general' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'random, 4 unread' })).toBeInTheDocument();
  });
});

describe('ChannelShell channel content', () => {
  it('renders an archived channel read only, with no composer', async () => {
    window.history.replaceState(null, '', '/channels/3');
    renderShell({
      sync: makeSyncState({ channels: [old], members: [alex], caughtUp: true }),
    });

    expect(screen.getByText('This channel is archived.')).toBeInTheDocument();
    expect(screen.getAllByText('archived').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    expect(await screen.findByText('Nothing here yet.')).toBeInTheDocument();
  });

  it('renders an enabled composer on an active channel', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell();

    expect(screen.getByLabelText('Message')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(
      screen.queryByText('Sending arrives in the next milestone.'),
    ).not.toBeInTheDocument();
  });

  it('shows the offline banner and catch-up line during a network failure', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell({
      sync: makeSyncState({
        channels: [general],
        members: [alex],
        syncing: true,
        caughtUp: false,
        error: 'network',
      }),
    });

    expect(
      screen.getByText("You're offline. Showing saved messages."),
    ).toBeInTheDocument();
    expect(screen.getByText('Catching up…')).toBeInTheDocument();
  });
});

describe('ChannelShell sending', () => {
  it('sends in the selected channel with the signed-in sender', async () => {
    window.history.replaceState(null, '', '/channels/2');
    const user = userEvent.setup();
    const { transport } = renderShell();

    await user.type(screen.getByLabelText('Message'), 'hello there{Enter}');

    await waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1));
    expect(transport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 2,
        senderId: 1,
        kind: 'text',
        text: 'hello there',
      }),
    );
  });

  it('sends exactly one GIF envelope through the transport', async () => {
    window.history.replaceState(null, '', '/channels/2');
    const user = userEvent.setup();
    mocks.searchGifs.mockResolvedValue([
      {
        id: 'hello-hi-662',
        url: 'https://static.klipy.com/ii/example/hello.gif',
        previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
        width: 498,
        height: 320,
        title: 'Hello',
      },
    ]);

    const { transport } = renderShell({
      config: {
        ...testConfig,
        gifEnabled: true,
        gifProvider: 'klipy',
        gifClientKey: 'client-key',
      },
    });

    await user.click(screen.getByRole('button', { name: 'Open GIF picker' }));
    const dialog = await screen.findByRole('dialog', { name: 'GIF picker' });
    await user.click(await within(dialog).findByRole('button', { name: 'Hello' }));

    await waitFor(() => expect(transport.send).toHaveBeenCalledTimes(1));
    expect(transport.send).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 2,
        senderId: 1,
        kind: 'gif',
        gif: {
          provider: 'klipy',
          id: 'hello-hi-662',
          url: 'https://static.klipy.com/ii/example/hello.gif',
          previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
          width: 498,
          height: 320,
          title: 'Hello',
        },
      }),
    );
  });

  it('hides the GIF button when the instance has no provider', () => {
    window.history.replaceState(null, '', '/channels/2');
    renderShell();

    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();
  });

  it('shows a safe error when a GIF send fails', async () => {
    window.history.replaceState(null, '', '/channels/2');
    const user = userEvent.setup();
    mocks.searchGifs.mockResolvedValue([
      {
        id: 'hello-hi-662',
        url: 'https://static.klipy.com/ii/example/hello.gif',
        previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
        width: 498,
        height: 320,
        title: 'Hello',
      },
    ]);

    renderShell({
      config: {
        ...testConfig,
        gifEnabled: true,
        gifProvider: 'klipy',
        gifClientKey: 'client-key',
      },
      transport: {
        send: vi.fn(async () => {
          throw new Error('transport down');
        }),
      },
    });

    await user.click(screen.getByRole('button', { name: 'Open GIF picker' }));
    const dialog = await screen.findByRole('dialog', { name: 'GIF picker' });
    await user.click(await within(dialog).findByRole('button', { name: 'Hello' }));

    expect(
      await within(dialog).findByText("Couldn't send that GIF. Try again."),
    ).toBeInTheDocument();
  });

  it('shows only the selected channel outbox rows', () => {    window.history.replaceState(null, '', '/channels/2');
    renderShell({
      outbox: makeOutboxState({
        items: [
          makeOutboxItem({ channelId: 1, text: 'channel one pending' }),
          makeOutboxItem({ channelId: 2, text: 'channel two pending' }),
        ],
      }),
    });

    expect(screen.getByText('channel two pending')).toBeInTheDocument();
    expect(screen.queryByText('channel one pending')).not.toBeInTheDocument();
  });

  it('retries and removes a failed outbox row', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    const item = makeOutboxItem({
      channelId: 1,
      text: 'stuck',
      lastError: 'network',
    });
    const { sender } = renderShell({
      outbox: makeOutboxState({ items: [item] }),
    });

    expect(screen.getByText('stuck')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(sender.retry).toHaveBeenCalledWith(item.id);

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(mocks.removeOutboxItem).toHaveBeenCalledWith(item.id),
    );
    await waitFor(() => expect(sender.drain).toHaveBeenCalled());
  });

  it('shows the unlock notice when sending is blocked', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell({
      canSend: false,
      sendNotice: 'Unlock this device to send messages.',
    });

    expect(
      screen.getByText('Unlock this device to send messages.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toBeDisabled();
  });
});

describe('ChannelShell admin controls', () => {
  it('creates a channel and refreshes the list', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    const { controller } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Create a channel' }));
    const dialog = screen.getByRole('dialog', { name: 'Create a channel' });
    await user.type(within(dialog).getByLabelText('Name'), 'new-channel');
    await user.type(within(dialog).getByLabelText('Topic (optional)'), 'A topic');
    await user.click(within(dialog).getByRole('button', { name: 'Create channel' }));

    await waitFor(() => {
      expect(mocks.createChannel).toHaveBeenCalledWith({
        name: 'new-channel',
        topic: 'A topic',
      });
    });
    expect(controller.syncOnce).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('edits a channel, including archiving it, and refreshes the list', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    const { controller } = renderShell();

    await user.click(screen.getByRole('button', { name: 'Edit general' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit general' });
    await user.click(within(dialog).getByLabelText(/Archived/));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.patchChannel).toHaveBeenCalledWith(1, {
        name: 'general',
        topic: null,
        position: 0,
        archived: true,
      });
    });
    expect(controller.syncOnce).toHaveBeenCalledTimes(1);
  });

  it('hides admin controls from members', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell({ account: memberAccount });

    expect(
      screen.queryByRole('button', { name: 'Create a channel' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Manage' }),
    ).not.toBeInTheDocument();
  });

  it('shows a Manage link to settings for admins', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell();

    expect(screen.getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'href',
      '/settings',
    );
  });
});

describe('ChannelShell mobile drawer', () => {
  it('opens the drawer, closes it on selection, and returns focus on Escape', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    renderShell();

    const menu = screen.getByRole('button', { name: 'Open menu' });
    await user.click(menu);

    const drawer = screen.getByRole('dialog', { name: 'Menu' });
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(drawer.contains(document.activeElement)).toBe(true);

    await user.click(within(drawer).getByRole('link', { name: 'random' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    });
    expect(window.location.pathname).toBe('/channels/2');

    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveFocus();
  });
});

describe('ChannelShell account action', () => {
  it('logs out from the sidebar', async () => {
    window.history.replaceState(null, '', '/channels/1');
    const user = userEvent.setup();
    const onLogout = vi.fn();
    renderShell({ onLogout });

    await user.click(screen.getByRole('button', { name: 'Log out' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows a busy label while logging out', () => {
    window.history.replaceState(null, '', '/channels/1');
    renderShell({ logoutBusy: true });

    expect(screen.getByRole('button', { name: 'Logging out…' })).toBeDisabled();
  });
});
