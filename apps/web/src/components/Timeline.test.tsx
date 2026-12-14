// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvelopeMedia } from '@bothy/shared/envelope';

import { MediaLoadError } from '../media/cache';
import {
  makeEnvelopeGif,
  makeEnvelopeMedia,
  makeMessage,
  makeOutboxItem,
} from '../test/chat-context';
import { Timeline } from './Timeline';

const names = new Map([
  [1, 'alex'],
  [2, 'sam'],
]);

function mediaImage(
  overrides: Partial<EnvelopeMedia> = {},
): EnvelopeMedia {
  return makeEnvelopeMedia(overrides);
}

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:media'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('Timeline', () => {
  it('renders sender names and message text', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({ seq: 1, senderId: 2, text: 'hello there' }),
          makeMessage({ seq: 2, senderId: 1, text: 'hi sam' }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('sam')).toBeInTheDocument();
    expect(screen.getByText('hello there')).toBeInTheDocument();
    expect(screen.getByText('alex')).toBeInTheDocument();
    expect(screen.getByText('hi sam')).toBeInTheDocument();
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveAttribute(
      'aria-live',
      'polite',
    );
  });

  it('right aligns the current account and leaves others on the left', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({ seq: 1, senderId: 2, text: 'theirs' }),
          makeMessage({ seq: 2, senderId: 1, text: 'mine' }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('mine').closest('li')).toHaveClass(
      'timeline-message-own',
    );
    expect(screen.getByText('theirs').closest('li')).not.toHaveClass(
      'timeline-message-own',
    );
  });

  it('shows an honest decrypt placeholder with the sender', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 5,
            senderId: 2,
            text: '',
            decryptFailed: true,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('Unable to decrypt')).toBeInTheDocument();
    expect(screen.getByText('sam')).toBeInTheDocument();
  });

  it('shows an attachment placeholder for a media message with no media', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media: null,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('Attachment')).toBeInTheDocument();
  });

  it('renders a decrypted image with its real dimensions', async () => {
    const loadMedia = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));
    const media = mediaImage({ width: 320, height: 200 });

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    const image = await screen.findByAltText('image');
    expect(image).toHaveAttribute('src', 'blob:media');
    expect(image).toHaveAttribute('width', '320');
    expect(image).toHaveAttribute('height', '200');
    expect(loadMedia).toHaveBeenCalledWith({
      id: media.id,
      key: media.key,
      mime: media.mime,
    });
  });

  it('loads the thumbnail first and the full image on open', async () => {
    const user = userEvent.setup();
    const thumb = {
      id: '00000000-0000-4000-8000-000000000011',
      key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      mime: 'image/webp',
      bytes: 256,
      width: 120,
      height: 80,
    };
    const media = mediaImage({ thumb });
    const loadMedia = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    expect(await screen.findByAltText('image')).toHaveAttribute('width', '120');
    expect(loadMedia).toHaveBeenCalledWith({
      id: thumb.id,
      key: thumb.key,
      mime: thumb.mime,
    });

    await user.click(screen.getByRole('button', { name: 'Open image' }));
    expect(screen.getByRole('dialog', { name: 'Image' })).toBeInTheDocument();
    await waitFor(() =>
      expect(loadMedia).toHaveBeenCalledWith({
        id: media.id,
        key: media.key,
        mime: media.mime,
      }),
    );
    await waitFor(() =>
      expect(screen.getAllByAltText('image')).toHaveLength(2),
    );

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByRole('dialog', { name: 'Image' }),
    ).not.toBeInTheDocument();
  });

  it('renders a video with controls but no autoplay', async () => {
    const loadMedia = vi.fn(async () => new Blob(['video'], { type: 'video/mp4' }));
    const media = mediaImage({
      mime: 'video/mp4',
      width: 0,
      height: 0,
    });

    const { container } = render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('video')).not.toBeNull();
    });
    const video = container.querySelector('video');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video).toHaveAttribute('src', 'blob:media');
    expect(video).not.toHaveAttribute('autoplay');
    expect(video).not.toHaveAttribute('loop');
  });

  it('keeps the caption under a media message', async () => {
    const loadMedia = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: 'look at this',
            media: mediaImage(),
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    expect(await screen.findByAltText('image')).toBeInTheDocument();
    expect(screen.getByText('look at this')).toBeInTheDocument();
  });

  it('shows "Media expired" when the blob is gone and keeps the caption', async () => {
    const loadMedia = vi.fn(async () => {
      throw new MediaLoadError('not_found');
    });

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: 'the text survives',
            media: mediaImage(),
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    expect(await screen.findByText('Media expired')).toBeInTheDocument();
    expect(screen.getByText('the text survives')).toBeInTheDocument();
  });

  it('shows "Unable to decrypt media" on a decrypt failure', async () => {
    const loadMedia = vi.fn(async () => {
      throw new MediaLoadError('decrypt');
    });

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media: mediaImage(),
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
      />,
    );

    expect(
      await screen.findByText('Unable to decrypt media'),
    ).toBeInTheDocument();
  });

  it('renders an unsent media row with its preview and caption', async () => {
    const loadMedia = vi.fn(async () => new Blob(['image'], { type: 'image/png' }));

    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        loadMedia={loadMedia}
        outboxItems={[
          makeOutboxItem({
            channelId: 1,
            senderId: 1,
            media: mediaImage(),
            text: 'queued photo',
          }),
        ]}
      />,
    );

    expect(await screen.findByAltText('image')).toBeInTheDocument();
    expect(screen.getByText('queued photo')).toBeInTheDocument();
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('shows the topic for an empty channel, or a neutral line without one', () => {
    const { rerender } = render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic="Anything goes"
      />,
    );

    expect(screen.getByText('Anything goes')).toBeInTheDocument();

    rerender(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('Nothing here yet.')).toBeInTheDocument();
  });

  it('groups consecutive messages from one sender inside five minutes', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 1,
            senderId: 2,
            text: 'first',
            sentAt: '2026-12-11T09:00:00.000Z',
          }),
          makeMessage({
            seq: 2,
            senderId: 2,
            text: 'second',
            sentAt: '2026-12-11T09:03:00.000Z',
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getAllByText('sam')).toHaveLength(1);
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.getByText('second')).toBeInTheDocument();
  });

  it('starts a new group after a five minute gap', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 1,
            senderId: 2,
            text: 'first',
            sentAt: '2026-12-11T09:00:00.000Z',
          }),
          makeMessage({
            seq: 2,
            senderId: 2,
            text: 'second',
            sentAt: '2026-12-11T09:06:00.000Z',
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getAllByText('sam')).toHaveLength(2);
  });

  it('starts a new group when the sender changes', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 1,
            senderId: 2,
            text: 'from sam',
            sentAt: '2026-12-11T09:00:00.000Z',
          }),
          makeMessage({
            seq: 2,
            senderId: 1,
            text: 'from alex',
            sentAt: '2026-12-11T09:01:00.000Z',
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getAllByText('sam')).toHaveLength(1);
    expect(screen.getAllByText('alex')).toHaveLength(1);
  });

  it('renders a pending outbox row with the clock state', () => {
    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({ channelId: 1, senderId: 1, text: 'queued text' }),
        ]}
      />,
    );

    expect(screen.getByText('queued text')).toBeInTheDocument();
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('renders a failed row with retry and remove', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onRemove = vi.fn();

    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({
            channelId: 1,
            senderId: 1,
            text: 'stuck text',
            lastError: 'network',
          }),
        ]}
        onRetry={onRetry}
        onRemove={onRemove}
      />,
    );

    expect(screen.getByText('Not sent.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('explains an archived send instead of retrying it', () => {
    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({
            channelId: 1,
            senderId: 1,
            text: 'archived text',
            lastError: 'channel_archived',
          }),
        ]}
      />,
    );

    expect(
      screen.getByText('Not sent. This channel is archived.'),
    ).toBeInTheDocument();
  });

  it('does not render a pending row whose envelope is already sent', () => {
    const id = '00000000-0000-4000-8000-000000000001';

    render(
      <Timeline
        channelId={1}
        messages={[makeMessage({ id, text: 'sent version' })]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({
            id,
            channelId: 1,
            senderId: 1,
            text: 'pending version',
          }),
        ]}
      />,
    );

    expect(screen.getByText('sent version')).toBeInTheDocument();
    expect(screen.queryByText('pending version')).not.toBeInTheDocument();
  });

  it('ignores outbox rows for another channel', () => {
    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({ channelId: 2, text: 'other channel' }),
        ]}
      />,
    );

    expect(screen.queryByText('other channel')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing here yet.')).toBeInTheDocument();
  });

  it('renders a GIF message with its caption', () => {
    const gif = makeEnvelopeGif({ title: 'Hello', width: 498, height: 320 });

    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 8,
            senderId: 2,
            kind: 'gif',
            text: 'a caption',
            media: null,
            gif,
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    const image = screen.getByAltText('Hello');
    expect(image).toHaveAttribute('src', gif.url);
    expect(image).toHaveAttribute('width', '498');
    expect(screen.getByText('a caption')).toBeInTheDocument();
  });

  it('renders a pending GIF outbox row', () => {
    render(
      <Timeline
        channelId={1}
        messages={[]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
        outboxItems={[
          makeOutboxItem({
            channelId: 1,
            senderId: 1,
            gif: makeEnvelopeGif({ title: 'Queued GIF' }),
            text: 'queued caption',
          }),
        ]}
      />,
    );

    expect(screen.getByAltText('Queued GIF')).toHaveAttribute(
      'src',
      makeEnvelopeGif().url,
    );
    expect(screen.getByText('queued caption')).toBeInTheDocument();
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('shows the unavailable fallback for an off-allowlist GIF URL', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 9,
            senderId: 2,
            kind: 'gif',
            text: null,
            media: null,
            gif: makeEnvelopeGif({
              title: 'Bad',
              url: 'https://evil.example/full.gif',
              previewUrl: 'https://evil.example/preview.webp',
            }),
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByRole('img', { name: 'GIF unavailable' })).toBeInTheDocument();
  });
});
