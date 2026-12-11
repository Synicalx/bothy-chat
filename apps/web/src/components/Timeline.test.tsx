import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { makeMessage, makeOutboxItem } from '../test/chat-context';
import { Timeline } from './Timeline';

const names = new Map([
  [1, 'alex'],
  [2, 'sam'],
]);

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

  it('shows an attachment placeholder for media', () => {
    render(
      <Timeline
        channelId={1}
        messages={[
          makeMessage({
            seq: 7,
            senderId: 2,
            kind: 'media',
            text: null,
            media: {
              id: '00000000-0000-4000-8000-000000000010',
              key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
              mime: 'image/png',
              bytes: 1024,
              width: 10,
              height: 10,
            },
          }),
        ]}
        senderNames={names}
        currentAccountId={1}
        topic={null}
      />,
    );

    expect(screen.getByText('Attachment')).toBeInTheDocument();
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
});
