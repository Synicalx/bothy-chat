// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { makeChannel } from '../test/chat-context';
import { ChannelDialog } from './ChannelDialog';

describe('ChannelDialog', () => {
  it('creates a channel with a name and optional topic', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => undefined);
    const onClose = vi.fn();

    render(
      <ChannelDialog mode="create" onClose={onClose} onSubmit={onSubmit} />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Create a channel' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('Name')).toHaveFocus();

    await user.type(screen.getByLabelText('Name'), 'random');
    await user.type(screen.getByLabelText('Topic (optional)'), 'Anything goes');
    await user.click(screen.getByRole('button', { name: 'Create channel' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'random',
        topic: 'Anything goes',
      });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('edits name, topic, position, and archived state', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const channel = makeChannel({
      id: 4,
      name: 'general',
      topic: 'Anything goes',
      position: 0,
    });

    render(
      <ChannelDialog
        mode="edit"
        channel={channel}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Edit general' })).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Topic (optional)'));
    await user.clear(screen.getByLabelText('Position'));
    await user.type(screen.getByLabelText('Position'), '3');
    await user.click(screen.getByLabelText(/Archived/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'general',
        topic: null,
        position: 3,
        archived: true,
      });
    });
  });

  it('keeps the dialog open and shows a generic error when saving fails', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {
      throw new Error('internal detail');
    });
    const onClose = vi.fn();

    render(
      <ChannelDialog mode="create" onClose={onClose} onSubmit={onSubmit} />,
    );

    await user.type(screen.getByLabelText('Name'), 'random');
    await user.click(screen.getByRole('button', { name: 'Create channel' }));

    expect(
      await screen.findByText("We couldn't save the channel. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Create a channel' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('internal detail');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <ChannelDialog
        mode="create"
        onClose={onClose}
        onSubmit={vi.fn(async () => undefined)}
      />,
    );

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
