// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { createRef, type ComponentProps } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  makeChannel,
  makeMessage,
  makeOutboxItem,
} from '../test/chat-context';
import { ChannelView } from './ChannelView';

function renderView(overrides: Partial<ComponentProps<typeof ChannelView>> = {}) {
  const props: ComponentProps<typeof ChannelView> = {
    channel: makeChannel({ id: 1, name: 'general', topic: 'Anything goes' }),
    messages: [],
    outboxItems: [],
    senderNames: new Map(),
    currentAccountId: 1,
    syncing: false,
    caughtUp: true,
    sending: false,
    canSend: true,
    sendNotice: null,
    error: null,
    drawerOpen: false,
    onOpenDrawer: vi.fn(),
    onSend: vi.fn(async () => undefined),
    gifEnabled: false,
    gifApiKey: '',
    onRetry: vi.fn(),
    onRemove: vi.fn(),
    menuButtonRef: createRef<HTMLButtonElement>(),
    ...overrides,
  };
  return render(<ChannelView {...props} />);
}

describe('ChannelView', () => {
  it('renders the channel header, topic, and an empty composer', () => {
    renderView();

    expect(screen.getByRole('heading', { name: 'general' })).toBeInTheDocument();
    expect(screen.getAllByText('Anything goes').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Message')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('sends typed text through onSend', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => undefined);
    renderView({ onSend });

    await user.type(screen.getByLabelText('Message'), 'hello there');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith({ text: 'hello there', media: null }),
    );
  });

  it('shows "No topic" when the channel has none', () => {
    renderView({ channel: makeChannel({ topic: null }) });
    expect(screen.getByText('No topic')).toBeInTheDocument();
  });

  it('shows the archived tag and replaces the composer', () => {
    renderView({
      channel: makeChannel({
        name: 'old',
        archivedAt: '2026-12-01T00:00:00Z',
      }),
    });

    expect(screen.getByText('archived')).toBeInTheDocument();
    expect(screen.getByText('This channel is archived.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  });

  it('shows a catch-up line while syncing before caught up', () => {
    renderView({ syncing: true, caughtUp: false });
    expect(screen.getByRole('status')).toHaveTextContent('Catching up…');
  });

  it('hides the catch-up line once caught up', () => {
    renderView({ syncing: false, caughtUp: true });
    expect(screen.queryByText('Catching up…')).not.toBeInTheDocument();
  });

  it('shows a static offline banner and keeps cached messages', () => {
    renderView({
      error: 'network',
      messages: [makeMessage({ text: 'saved message' })],
      senderNames: new Map([[2, 'sam']]),
    });

    expect(screen.getByText("You're offline. Showing saved messages.")).toBeInTheDocument();
    expect(screen.getByText('saved message')).toBeInTheDocument();
  });

  it('shows the empty channel copy inside the timeline', () => {
    renderView({ channel: makeChannel({ topic: null }) });
    expect(screen.getByText('Nothing here yet.')).toBeInTheDocument();
  });

  it('renders pending outbox rows', () => {
    renderView({
      outboxItems: [makeOutboxItem({ text: 'still sending', senderId: 1 })],
    });

    expect(screen.getByText('still sending')).toBeInTheDocument();
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('shows the unlock notice when the device cannot send', () => {
    renderView({
      canSend: false,
      sendNotice: 'Unlock this device to send messages.',
    });

    expect(
      screen.getByText('Unlock this device to send messages.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toBeDisabled();
  });

  it('hides the GIF picker when the instance has no provider', () => {
    renderView();
    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();
  });

  it('passes GIF props through to the composer', async () => {
    const user = userEvent.setup();
    const onSendGif = vi.fn(async () => undefined);
    const searchGifs = vi.fn(async () => [
      {
        id: 'hello-hi-662',
        url: 'https://static.klipy.com/ii/example/hello.gif',
        previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
        width: 498,
        height: 320,
        title: 'Hello',
      },
    ]);

    renderView({
      gifEnabled: true,
      gifApiKey: 'client-key',
      onSendGif,
      searchGifs,
    });

    await user.click(screen.getByRole('button', { name: 'Open GIF picker' }));
    const dialog = await screen.findByRole('dialog', { name: 'GIF picker' });
    await user.click(await within(dialog).findByRole('button', { name: 'Hello' }));

    await waitFor(() => expect(onSendGif).toHaveBeenCalledTimes(1));
    expect(searchGifs).toHaveBeenCalledWith('', expect.any(AbortSignal));
  });
});
