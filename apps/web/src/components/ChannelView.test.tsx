import { createRef, type ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { makeChannel, makeMessage } from '../test/chat-context';
import { ChannelView } from './ChannelView';

function renderView(overrides: Partial<ComponentProps<typeof ChannelView>> = {}) {
  const props: ComponentProps<typeof ChannelView> = {
    channel: makeChannel({ id: 1, name: 'general', topic: 'Anything goes' }),
    messages: [],
    senderNames: new Map(),
    currentAccountId: 1,
    syncing: false,
    caughtUp: true,
    error: null,
    drawerOpen: false,
    onOpenDrawer: vi.fn(),
    menuButtonRef: createRef<HTMLButtonElement>(),
    ...overrides,
  };
  return render(<ChannelView {...props} />);
}

describe('ChannelView', () => {
  it('renders the channel header, topic, and a disabled composer', () => {
    renderView();

    expect(screen.getByRole('heading', { name: 'general' })).toBeInTheDocument();
    expect(screen.getAllByText('Anything goes').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Message')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(
      screen.getByText('Sending arrives in the next milestone.'),
    ).toBeInTheDocument();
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
});
