// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MouseEvent } from 'react';

import type { StoredChannel } from '../db/idb';
import { navigate } from '../router';

function channelLabel(channel: StoredChannel, unread: number): string {
  const parts = [channel.name];
  if (unread > 0) {
    parts.push(`${unread} unread`);
  }
  if (channel.archivedAt !== null) {
    parts.push('archived');
  }
  return parts.join(', ');
}

function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey
  );
}

/** Active channels first by position, then archived channels by position. */
export function sortChannelsForSidebar(
  channels: readonly StoredChannel[],
): StoredChannel[] {
  return [...channels].sort((left, right) => {
    const leftArchived = left.archivedAt === null ? 0 : 1;
    const rightArchived = right.archivedAt === null ? 0 : 1;
    if (leftArchived !== rightArchived) {
      return leftArchived - rightArchived;
    }
    if (left.position !== right.position) {
      return left.position - right.position;
    }
    return left.id - right.id;
  });
}

interface ChannelListProps {
  readonly channels: readonly StoredChannel[];
  readonly unread: ReadonlyMap<number, number>;
  readonly selectedId: number | null;
  readonly isAdmin: boolean;
  readonly onSelect?: () => void;
  readonly onEdit?: (channel: StoredChannel) => void;
}

/**
 * Channels in sidebar order: active by position, then archived by position.
 * Unread counts live in the accessible label as well as the visible badge.
 */
export function ChannelList({
  channels,
  unread,
  selectedId,
  isAdmin,
  onSelect,
  onEdit,
}: ChannelListProps) {
  const ordered = sortChannelsForSidebar(channels);

  return (
    <ul className="channel-list">
      {ordered.map((channel) => {
        const count = unread.get(channel.id) ?? 0;
        const archived = channel.archivedAt !== null;
        const selected = channel.id === selectedId;
        const href = `/channels/${channel.id}`;

        return (
          <li
            key={channel.id}
            className={`channel-row${archived ? ' channel-row-archived' : ''}`}
          >
            <a
              href={href}
              className="channel-link"
              aria-current={selected ? 'page' : undefined}
              aria-label={channelLabel(channel, count)}
              onClick={(event) => {
                if (!isPlainClick(event)) {
                  return;
                }
                event.preventDefault();
                navigate(href);
                onSelect?.();
              }}
            >
              <span className="channel-name" aria-hidden="true">
                {channel.name}
              </span>
              {count > 0 && (
                <span className="unread-badge" aria-hidden="true">
                  {count}
                </span>
              )}
              {archived && (
                <span className="channel-tag" aria-hidden="true">
                  archived
                </span>
              )}
            </a>
            {isAdmin && onEdit !== undefined && (
              <button
                type="button"
                className="button-secondary channel-edit"
                aria-label={`Edit ${channel.name}`}
                onClick={() => onEdit(channel)}
              >
                Edit
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
