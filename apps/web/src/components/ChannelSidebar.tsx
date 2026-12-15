// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { StoredChannel, StoredMember } from '../db/idb';
import { AppLink } from './AppLink';
import { ChannelList } from './ChannelList';
import { MemberList } from './MemberList';

interface ChannelSidebarProps {
  readonly serverName: string;
  readonly channels: readonly StoredChannel[];
  readonly unread: ReadonlyMap<number, number>;
  readonly selectedId: number | null;
  readonly members: readonly StoredMember[];
  readonly currentAccountId: number;
  readonly username: string;
  readonly isAdmin: boolean;
  readonly onSelectChannel?: () => void;
  readonly onCreateChannel: () => void;
  readonly onEditChannel: (channel: StoredChannel) => void;
  readonly onLogout: () => void;
  readonly logoutBusy: boolean;
}

/**
 * The sidebar and drawer share this content: server name, channels, members,
 * and the signed-in account with a settings link and log out.
 */
export function ChannelSidebar({
  serverName,
  channels,
  unread,
  selectedId,
  members,
  currentAccountId,
  username,
  isAdmin,
  onSelectChannel,
  onCreateChannel,
  onEditChannel,
  onLogout,
  logoutBusy,
}: ChannelSidebarProps) {
  return (
    <div className="sidebar-inner">
      <p className="product sidebar-server">{serverName}</p>

      <nav className="channel-nav" aria-label="Channels">
        <div className="sidebar-section-header">
          <h2>Channels</h2>
          {isAdmin && (
            <button
              type="button"
              className="button-secondary icon-button"
              aria-label="Create a channel"
              onClick={onCreateChannel}
            >
              +
            </button>
          )}
        </div>
        {channels.length === 0 ? (
          <p className="sidebar-empty">No channels yet.</p>
        ) : (
          <ChannelList
            channels={channels}
            unread={unread}
            selectedId={selectedId}
            isAdmin={isAdmin}
            onSelect={onSelectChannel}
            onEdit={onEditChannel}
          />
        )}
      </nav>

      <section className="sidebar-members" aria-label="Members">
        <div className="sidebar-section-header">
          <h2>Members</h2>
          {isAdmin && (
            <AppLink href="/settings" className="sidebar-manage-link">
              Manage
            </AppLink>
          )}
        </div>
        <MemberList members={members} currentAccountId={currentAccountId} />
      </section>

      <div className="sidebar-account">
        <p className="sidebar-username">{username}</p>
        <AppLink href="/settings" className="sidebar-settings-link">
          Settings
        </AppLink>
        <button
          type="button"
          className="button-secondary"
          onClick={onLogout}
          disabled={logoutBusy}
        >
          {logoutBusy ? 'Logging out…' : 'Log out'}
        </button>
      </div>
    </div>
  );
}
