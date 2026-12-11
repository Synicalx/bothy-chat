import type { RefObject } from 'react';

import type { StoredChannel, StoredMessage } from '../db/idb';
import type { SyncError } from '../sync/service';
import { MenuButton } from './Drawer';
import { OfflineBanner } from './OfflineBanner';
import { Timeline } from './Timeline';

interface ChannelViewProps {
  readonly channel: StoredChannel;
  readonly messages: readonly StoredMessage[];
  readonly senderNames: ReadonlyMap<number, string>;
  readonly currentAccountId: number;
  readonly syncing: boolean;
  readonly caughtUp: boolean;
  readonly error: SyncError;
  readonly drawerOpen: boolean;
  readonly onOpenDrawer: () => void;
  readonly menuButtonRef: RefObject<HTMLButtonElement | null>;
}

/** One channel: header, optional offline and catch-up lines, timeline, composer. */
export function ChannelView({
  channel,
  messages,
  senderNames,
  currentAccountId,
  syncing,
  caughtUp,
  error,
  drawerOpen,
  onOpenDrawer,
  menuButtonRef,
}: ChannelViewProps) {
  const archived = channel.archivedAt !== null;

  return (
    <section className="channel-view" aria-labelledby="channel-title">
      <header className="channel-header">
        <MenuButton
          buttonRef={menuButtonRef}
          expanded={drawerOpen}
          onClick={onOpenDrawer}
        />
        <div className="channel-heading">
          <h1 id="channel-title">{channel.name}</h1>
          <p className="channel-topic">{channel.topic ?? 'No topic'}</p>
        </div>
        {archived && <span className="channel-tag channel-header-tag">archived</span>}
      </header>

      {error === 'network' && <OfflineBanner />}

      {syncing && !caughtUp && (
        <p className="sync-progress" role="status">
          Catching up…
        </p>
      )}

      <Timeline
        channelId={channel.id}
        messages={messages}
        senderNames={senderNames}
        currentAccountId={currentAccountId}
        topic={channel.topic}
      />

      {archived ? (
        <p className="composer-archived">This channel is archived.</p>
      ) : (
        <div className="composer">
          <div className="composer-row">
            <input
              type="text"
              className="composer-input"
              aria-label="Message"
              placeholder="Write a message"
              disabled
            />
            <button type="button" disabled>
              Send
            </button>
          </div>
          <p className="composer-note">Sending arrives in the next milestone.</p>
        </div>
      )}
    </section>
  );
}
