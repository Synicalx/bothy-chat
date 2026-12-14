// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeChannel } from '../test/chat-context';
import { ChannelList } from './ChannelList';

const general = makeChannel({ id: 1, name: 'general', position: 0 });
const random = makeChannel({ id: 2, name: 'random', position: 1 });
const old = makeChannel({
  id: 3,
  name: 'old',
  position: 0,
  archivedAt: '2026-12-01T00:00:00Z',
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('ChannelList', () => {
  it('shows active channels by position, then archived channels dimmed with a tag', () => {
    render(
      <ChannelList
        channels={[old, random, general]}
        unread={new Map()}
        selectedId={null}
        isAdmin={false}
      />,
    );

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
      'general',
      'random',
      'old, archived',
    ]);

    const archivedRow = links[2]?.closest('li');
    expect(archivedRow).toHaveClass('channel-row-archived');
    expect(within(links[2] as HTMLElement).getByText('archived')).toBeInTheDocument();
  });

  it('shows unread counts on the badge and in the accessible label', () => {
    render(
      <ChannelList
        channels={[general]}
        unread={new Map([[1, 3]])}
        selectedId={null}
        isAdmin={false}
      />,
    );

    const link = screen.getByRole('link', { name: 'general, 3 unread' });
    expect(within(link).getByText('3')).toBeInTheDocument();
  });

  it('hides zero unread counts', () => {
    render(
      <ChannelList
        channels={[general]}
        unread={new Map([[1, 0]])}
        selectedId={null}
        isAdmin={false}
      />,
    );

    expect(screen.getByRole('link', { name: 'general' })).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('marks the open channel as the current page', () => {
    render(
      <ChannelList
        channels={[general, random]}
        unread={new Map()}
        selectedId={2}
        isAdmin={false}
      />,
    );

    expect(screen.getByRole('link', { name: 'general' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByRole('link', { name: 'random' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('navigates without a reload and notifies the drawer', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();

    render(
      <ChannelList
        channels={[general, random]}
        unread={new Map()}
        selectedId={1}
        isAdmin={false}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole('link', { name: 'random' }));

    expect(window.location.pathname).toBe('/channels/2');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('shows admin edit actions only to admins', () => {
    const onEdit = vi.fn();
    const { rerender } = render(
      <ChannelList
        channels={[general]}
        unread={new Map()}
        selectedId={null}
        isAdmin
        onEdit={onEdit}
      />,
    );

    expect(screen.getByRole('button', { name: 'Edit general' })).toBeInTheDocument();

    rerender(
      <ChannelList
        channels={[general]}
        unread={new Map()}
        selectedId={null}
        isAdmin={false}
        onEdit={onEdit}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Edit general' })).not.toBeInTheDocument();
  });
});
