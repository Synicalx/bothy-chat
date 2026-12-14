// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useRef } from 'react';
import { SENDER_GROUP_WINDOW_MS } from '@bothy/shared/config';

import type { StoredMessage, StoredOutboxItem } from '../db/idb';
import type { MediaDescriptor } from '../media/cache';
import { GifView } from './GifView';
import { MediaView } from './MediaView';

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

function timestampOf(sentAt: string): number {
  const value = Date.parse(sentAt);
  return Number.isNaN(value) ? 0 : value;
}

interface SentGroup {
  readonly key: number;
  readonly senderId: number;
  readonly own: boolean;
  readonly time: string;
  lastTimestamp: number;
  messages: StoredMessage[];
}

/**
 * Consecutive messages from one sender inside `SENDER_GROUP_WINDOW_MS` form a
 * group. A sender change or a larger gap starts a new one.
 */
function groupMessages(
  messages: readonly StoredMessage[],
  currentAccountId: number,
): SentGroup[] {
  const sorted = [...messages].sort((left, right) => left.seq - right.seq);
  const groups: SentGroup[] = [];

  for (const message of sorted) {
    const timestamp = timestampOf(message.sentAt);
    const last = groups[groups.length - 1];

    if (
      last !== undefined &&
      last.senderId === message.senderId &&
      Math.abs(timestamp - last.lastTimestamp) <= SENDER_GROUP_WINDOW_MS
    ) {
      last.messages.push(message);
      last.lastTimestamp = timestamp;
      continue;
    }

    groups.push({
      key: message.seq,
      senderId: message.senderId,
      own: message.senderId === currentAccountId,
      time: message.sentAt,
      lastTimestamp: timestamp,
      messages: [message],
    });
  }

  return groups;
}

interface PendingEntry {
  readonly item: StoredOutboxItem;
  readonly createdAt: string;
}

function sortPending(
  items: readonly StoredOutboxItem[],
  sentIds: ReadonlySet<string>,
  channelId: number,
): StoredOutboxItem[] {
  return items
    .filter((item) => item.channelId === channelId && !sentIds.has(item.envelope.id))
    .map((item): PendingEntry => ({
      item,
      createdAt: item.createdAt ?? item.envelope.sentAt,
    }))
    .sort((left, right) => {
      if (left.createdAt !== right.createdAt) {
        return left.createdAt < right.createdAt ? -1 : 1;
      }
      return left.item.id < right.item.id ? -1 : 1;
    })
    .map((entry) => entry.item);
}

function ClockIcon() {
  return (
    <svg
      className="outbox-clock"
      viewBox="0 0 16 16"
      width="12"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M8 4.5V8l2.5 1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

interface MessageBodyProps {
  readonly message: StoredMessage;
  readonly loadMedia?: (descriptor: MediaDescriptor) => Promise<Blob>;
}

function MessageBody({ message, loadMedia }: MessageBodyProps) {
  return (
    <div className="message-body">
      {message.decryptFailed === true ? (
        <p className="message-text">Unable to decrypt</p>
      ) : (
        <>
          {message.kind === 'media' &&
            (message.media !== null ? (
              <MediaView media={message.media} loadMedia={loadMedia} />
            ) : (
              <p className="message-text message-media">Attachment</p>
            ))}
          {message.kind === 'gif' && message.gif !== null && (
            <GifView gif={message.gif} />
          )}
          {message.kind === 'gif' && message.gif === null && (
            <p className="message-text message-media">GIF unavailable</p>
          )}
          {message.text !== null && message.text.length > 0 && (
            <p className="message-text">{message.text}</p>
          )}
        </>
      )}
      <time className="message-time-detail" dateTime={message.sentAt}>
        {formatTime(message.sentAt)}
      </time>
    </div>
  );
}

interface TimelineProps {
  readonly channelId: number;
  readonly messages: readonly StoredMessage[];
  readonly senderNames: ReadonlyMap<number, string>;
  readonly currentAccountId: number;
  readonly topic: string | null;
  /** Plaintext outbox rows, already filtered by the caller or not. */
  readonly outboxItems?: readonly StoredOutboxItem[];
  readonly onRetry?: (id: string) => void;
  readonly onRemove?: (id: string) => void;
  /** Injectable media loader; defaults to the real decrypted cache. */
  readonly loadMedia?: (descriptor: MediaDescriptor) => Promise<Blob>;
}

/**
 * The channel timeline, oldest at the top and newest at the bottom, scrolled to
 * the bottom on open. Sent messages are grouped by sender and window; local
 * outbox rows follow in creation order with pending and failed states.
 */
export function Timeline({
  channelId,
  messages,
  senderNames,
  currentAccountId,
  topic,
  outboxItems = [],
  onRetry,
  onRemove,
  loadMedia,
}: TimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const sentIds = new Set(messages.map((message) => message.id));
  const pending = sortPending(outboxItems, sentIds, channelId);
  const groups = groupMessages(messages, currentAccountId);

  useEffect(() => {
    const container = containerRef.current;
    if (container !== null) {
      container.scrollTop = container.scrollHeight;
    }
  }, [channelId, messages.length, pending.length]);

  const emptyText =
    topic !== null && topic.length > 0 ? topic : 'Nothing here yet.';

  return (
    <div
      ref={containerRef}
      className="timeline"
      role="log"
      aria-live="polite"
      aria-relevant="additions"
      aria-label="Messages"
    >
      {groups.length === 0 && pending.length === 0 ? (
        <p className="timeline-empty">{emptyText}</p>
      ) : (
        <ol className="timeline-list">
          {groups.map((group) => {
            const sender =
              senderNames.get(group.senderId) ?? 'Unknown member';

            return (
              <li
                key={group.key}
                className={[
                  'timeline-message',
                  'timeline-group',
                  group.own ? 'timeline-message-own' : '',
                ]
                  .filter((value) => value.length > 0)
                  .join(' ')}
              >
                <div className="message-meta">
                  <span className="message-sender">{sender}</span>
                  <time className="message-time" dateTime={group.time}>
                    {formatTime(group.time)}
                  </time>
                </div>
                {group.messages.map((message) => (
                  <MessageBody
                    key={message.seq}
                    message={message}
                    loadMedia={loadMedia}
                  />
                ))}
              </li>
            );
          })}

          {pending.map((item) => {
            const own = item.envelope.senderId === currentAccountId;
            const sender =
              senderNames.get(item.envelope.senderId) ?? 'Unknown member';
            const failed = item.lastError !== undefined;
            const archived = item.lastError === 'channel_archived';

            return (
              <li
                key={`outbox-${item.id}`}
                className={[
                  'timeline-message',
                  'timeline-outbox',
                  own ? 'timeline-message-own' : '',
                  failed ? 'timeline-outbox-failed' : 'timeline-outbox-pending',
                ]
                  .filter((value) => value.length > 0)
                  .join(' ')}
              >
                <div className="message-meta">
                  <span className="message-sender">{sender}</span>
                  <time
                    className="message-time"
                    dateTime={item.createdAt ?? item.envelope.sentAt}
                  >
                    {formatTime(item.createdAt ?? item.envelope.sentAt)}
                  </time>
                </div>

                {item.envelope.media !== undefined &&
                  item.envelope.media !== null && (
                    <MediaView media={item.envelope.media} loadMedia={loadMedia} />
                  )}

                {item.envelope.gif !== undefined &&
                  item.envelope.gif !== null && (
                    <GifView gif={item.envelope.gif} />
                  )}

                {item.envelope.text !== undefined &&
                  item.envelope.text.length > 0 && (
                    <p className="message-text">{item.envelope.text}</p>
                  )}

                {failed ? (
                  <div className="outbox-status">
                    <p className="outbox-failed">
                      {archived
                        ? 'Not sent. This channel is archived.'
                        : 'Not sent.'}
                    </p>
                    <div className="outbox-actions">
                      <button
                        type="button"
                        className="button-secondary outbox-action"
                        onClick={() => onRetry?.(item.id)}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        className="button-secondary outbox-action"
                        onClick={() => onRemove?.(item.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="outbox-pending" role="status">
                    <ClockIcon />
                    <span>Sending…</span>
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
