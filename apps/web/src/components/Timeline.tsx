import { useEffect, useRef } from 'react';

import type { StoredMessage } from '../db/idb';

function formatTime(sentAt: string): string {
  const date = new Date(sentAt);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

interface TimelineProps {
  readonly channelId: number;
  readonly messages: readonly StoredMessage[];
  readonly senderNames: ReadonlyMap<number, string>;
  readonly currentAccountId: number;
  readonly topic: string | null;
}

/**
 * A read-only timeline, oldest at the top and newest at the bottom, scrolled to
 * the bottom on open. Grouping, pending states, and media rendering arrive in a
 * later milestone; a decrypt failure is an honest placeholder.
 */
export function Timeline({
  channelId,
  messages,
  senderNames,
  currentAccountId,
  topic,
}: TimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container !== null) {
      container.scrollTop = container.scrollHeight;
    }
  }, [channelId, messages.length]);

  return (
    <div
      ref={containerRef}
      className="timeline"
      role="log"
      aria-live="polite"
      aria-relevant="additions"
      aria-label="Messages"
    >
      {messages.length === 0 ? (
        <p className="timeline-empty">{topic ?? 'Nothing here yet.'}</p>
      ) : (
        <ol className="timeline-list">
          {messages.map((message) => {
            const own = message.senderId === currentAccountId;
            const sender = senderNames.get(message.senderId) ?? 'Unknown member';

            return (
              <li
                key={message.seq}
                className={[
                  'timeline-message',
                  own ? 'timeline-message-own' : '',
                  message.decryptFailed === true ? 'timeline-message-failed' : '',
                ]
                  .filter((value) => value.length > 0)
                  .join(' ')}
              >
                <div className="message-meta">
                  <span className="message-sender">{sender}</span>
                  <time className="message-time" dateTime={message.sentAt}>
                    {formatTime(message.sentAt)}
                  </time>
                </div>
                {message.decryptFailed === true ? (
                  <p className="message-text">Unable to decrypt</p>
                ) : (
                  <>
                    {message.kind === 'media' && (
                      <p className="message-text message-media">Attachment</p>
                    )}
                    {message.text !== null && message.text.length > 0 && (
                      <p className="message-text">{message.text}</p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
