import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { makeMessage } from '../test/chat-context';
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
});
