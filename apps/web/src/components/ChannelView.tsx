// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ReactNode, RefObject } from 'react';
import type { EnvelopeGif, EnvelopeMedia } from '@bothy/shared/envelope';

import type { StoredChannel, StoredMessage, StoredOutboxItem } from '../db/idb';
import type { GifSearchResult } from '../gifs/klipy';
import type { SyncError } from '../sync/service';
import { Composer, type ComposerDraft } from './Composer';
import { MenuButton } from './Drawer';
import { OfflineBanner } from './OfflineBanner';
import { Timeline } from './Timeline';

interface ChannelViewProps {
  readonly channel: StoredChannel;
  readonly messages: readonly StoredMessage[];
  readonly outboxItems: readonly StoredOutboxItem[];
  readonly senderNames: ReadonlyMap<number, string>;
  readonly currentAccountId: number;
  readonly syncing: boolean;
  readonly caughtUp: boolean;
  readonly sending: boolean;
  readonly canSend: boolean;
  readonly sendNotice: ReactNode;
  readonly error: SyncError;
  readonly drawerOpen: boolean;
  readonly onOpenDrawer: () => void;
  readonly onSend: (draft: ComposerDraft) => Promise<void>;
  /** Injectable media preparer; defaults to the real processing service. */
  readonly prepareMedia?: (file: File) => Promise<EnvelopeMedia>;
  readonly gifEnabled: boolean;
  readonly gifApiKey: string;
  readonly onSendGif?: (gif: EnvelopeGif) => Promise<void>;
  readonly searchGifs?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<GifSearchResult[]>;
  readonly onRetry: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly menuButtonRef: RefObject<HTMLButtonElement | null>;
}

/** One channel: header, optional offline and catch-up lines, timeline, composer. */
export function ChannelView({
  channel,
  messages,
  outboxItems,
  senderNames,
  currentAccountId,
  syncing,
  caughtUp,
  sending,
  canSend,
  sendNotice,
  error,
  drawerOpen,
  onOpenDrawer,
  onSend,
  prepareMedia,
  gifEnabled,
  gifApiKey,
  onSendGif,
  searchGifs,
  onRetry,
  onRemove,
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
        outboxItems={outboxItems}
        senderNames={senderNames}
        currentAccountId={currentAccountId}
        topic={channel.topic}
        onRetry={onRetry}
        onRemove={onRemove}
      />

      {archived ? (
        <p className="composer-archived">This channel is archived.</p>
      ) : (
        <Composer
          canSend={canSend}
          sending={sending}
          notice={sendNotice}
          onSend={onSend}
          prepareMedia={prepareMedia}
          gifEnabled={gifEnabled}
          gifApiKey={gifApiKey}
          onSendGif={onSendGif}
          searchGifs={searchGifs}
        />
      )}
    </section>
  );
}
