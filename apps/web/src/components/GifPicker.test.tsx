// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GIF_SEARCH_DEBOUNCE_MS } from '@bothy/shared/config';
import type { EnvelopeGif } from '@bothy/shared/envelope';

import { GifSearchError, type GifSearchResult } from '../gifs/klipy';
import { GifPicker } from './GifPicker';

const results: readonly GifSearchResult[] = [
  {
    id: 'hello-hi-662',
    url: 'https://static.klipy.com/ii/example/hello.gif',
    previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
    width: 498,
    height: 320,
    title: 'Hello',
  },
  {
    id: 'wave-123',
    url: 'https://static1.klipy.com/ii/example/wave.gif',
    previewUrl: 'https://static1.klipy.com/ii/example/wave.webp',
    width: 240,
    height: 180,
  },
];

function renderPicker(overrides: {
  onSelect?: (gif: EnvelopeGif) => void | Promise<void>;
  onClose?: () => void;
  search?: (query: string, signal?: AbortSignal) => Promise<GifSearchResult[]>;
} = {}) {
  const search = overrides.search ?? vi.fn(async () => [...results]);
  const onSelect =
    overrides.onSelect ?? vi.fn<(gif: EnvelopeGif) => Promise<void>>(async () => undefined);
  const onClose = overrides.onClose ?? vi.fn();

  render(
    <GifPicker
      apiKey="test-client-key"
      onSelect={onSelect}
      onClose={onClose}
      search={search}
    />,
  );

  return { search, onSelect, onClose };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('GifPicker', () => {
  it('loads trending on open, focuses search, and shows attribution', async () => {
    const { search } = renderPicker();

    expect(search).toHaveBeenCalledWith('', expect.any(AbortSignal));
    expect(
      await screen.findByRole('button', { name: 'Hello' }),
    ).toBeInTheDocument();

    const input = screen.getByPlaceholderText('Search KLIPY');
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('maxlength', '64');
    expect(screen.getByRole('dialog', { name: 'GIF picker' })).toHaveAttribute(
      'aria-modal',
      'true',
    );
    expect(screen.getByText('Powered by KLIPY')).toBeInTheDocument();
    expect(
      screen.getByText(
        'GIFs load directly from KLIPY and are not end-to-end encrypted.',
      ),
    ).toBeInTheDocument();
  });

  it('debounces typing and coalesces keystrokes', async () => {
    vi.useFakeTimers();
    const { search } = renderPicker();

    await vi.advanceTimersByTimeAsync(0);
    expect(search).toHaveBeenCalledTimes(1);

    const input = screen.getByPlaceholderText('Search KLIPY');
    fireEvent.change(input, { target: { value: 'c' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GIF_SEARCH_DEBOUNCE_MS - 1);
    });
    expect(search).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: 'cat' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GIF_SEARCH_DEBOUNCE_MS);
    });

    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenLastCalledWith('cat', expect.any(AbortSignal));
  });

  it('aborts the in-flight search when the query changes or it unmounts', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const search = vi.fn(
      (_query: string, signal?: AbortSignal) =>
        new Promise<GifSearchResult[]>(() => {
          if (signal !== undefined) {
            signals.push(signal);
          }
        }),
    );
    const { unmount } = render(
      <GifPicker
        apiKey="test-client-key"
        onSelect={vi.fn()}
        onClose={vi.fn()}
        search={search}
      />,
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);

    fireEvent.change(screen.getByPlaceholderText('Search KLIPY'), {
      target: { value: 'cat' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GIF_SEARCH_DEBOUNCE_MS);
    });

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('selects a GIF with provider metadata and closes on success', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(async () => undefined);
    const onClose = vi.fn();
    const { search } = renderPicker({ onSelect, onClose });

    await user.click(await screen.findByRole('button', { name: 'Hello' }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith({
      provider: 'klipy',
      id: 'hello-hi-662',
      url: 'https://static.klipy.com/ii/example/hello.gif',
      previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
      width: 498,
      height: 320,
      title: 'Hello',
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('omits an absent title from the envelope metadata', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn<(gif: EnvelopeGif) => Promise<void>>(
      async () => undefined,
    );
    renderPicker({ onSelect });

    await user.click(await screen.findByRole('button', { name: 'GIF' }));

    const gif = onSelect.mock.calls[0]?.[0];
    expect(gif).toMatchObject({ id: 'wave-123', provider: 'klipy' });
    expect(gif).not.toHaveProperty('title');
  });

  it('shows an empty state without rendering a grid', async () => {
    renderPicker({ search: vi.fn(async () => []) });

    expect(await screen.findByText('No GIFs found.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('shows a safe error when the search fails', async () => {
    renderPicker({
      search: vi.fn(async () => {
        throw new GifSearchError('rate_limited');
      }),
    });

    expect(
      await screen.findByText('Too many GIF searches. Wait a moment and try again.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Powered by KLIPY')).toBeInTheDocument();
  });

  it('shows an error when sending fails and stays open', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn(async () => {
      throw new Error('send failed');
    });
    const onClose = vi.fn();
    renderPicker({ onSelect, onClose });

    await user.click(await screen.findByRole('button', { name: 'Hello' }));

    expect(
      await screen.findByText("Couldn't send that GIF. Try again."),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes with the close button or Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderPicker({ onClose });

    await screen.findByRole('button', { name: 'Hello' });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
