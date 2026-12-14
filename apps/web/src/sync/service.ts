// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ChannelsResponse, SyncResponse } from '@bothy/shared';
import {
  PAGE_SIZE,
  POLL_INTERVAL_HIDDEN_MS,
  POLL_INTERVAL_VISIBLE_MS,
} from '@bothy/shared/config';

import type { MemberSummary } from '../api/schemas';
import { ApiClientError } from '../api/transport';
import type { StoredChannel, StoredMember, StoredMessage } from '../db/idb';
import { decryptSyncMessage } from '../messages/decrypt';
import {
  getCachedChannels,
  getCachedConfigVersion,
  getCachedMembers,
  getLastSeq,
  getUnreadCounts,
  putMessages,
  setCachedChannels,
  setCachedConfigVersion,
  setCachedMembers,
  setLastSeq,
} from '../messages/store';

/**
 * The channel and message endpoints the sync service needs. `src/api/endpoints.ts`
 * satisfies it, and tests inject the same shape.
 */
export interface SyncApi {
  getSync(since?: number, limit?: number): Promise<SyncResponse>;
  getChannels(): Promise<ChannelsResponse>;
  getMembers(): Promise<{ readonly members: readonly MemberSummary[] }>;
}

/** Key access plus the automatic grant loop, injected from `KeyService`. */
export interface SyncKeys {
  getServerKey(version: number): Promise<Uint8Array | null>;
  grantPending(): Promise<{ written: number; skipped: number }>;
}

export type SyncError = 'network' | 'unauthorized' | null;

export interface SyncState {
  readonly syncing: boolean;
  readonly caughtUp: boolean;
  readonly lastSeq: number;
  readonly configVersion: number;
  readonly channels: readonly StoredChannel[];
  readonly members: readonly StoredMember[];
  readonly unread: ReadonlyMap<number, number>;
  readonly error: SyncError;
}

interface CachedState {
  readonly lastSeq: number;
  readonly configVersion: number | null;
  readonly channels: readonly StoredChannel[];
  readonly members: readonly StoredMember[];
  readonly unread: ReadonlyMap<number, number>;
}

function initialState(): SyncState {
  return {
    syncing: false,
    caughtUp: false,
    lastSeq: 0,
    configVersion: 0,
    channels: [],
    members: [],
    unread: new Map<number, number>(),
    error: null,
  };
}

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

function classifyError(error: unknown): Exclude<SyncError, null> {
  return isUnauthorized(error) ? 'unauthorized' : 'network';
}

function compareChannels(left: StoredChannel, right: StoredChannel): number {
  if (left.position !== right.position) {
    return left.position - right.position;
  }
  return left.id - right.id;
}

/**
 * The client sync loop. React-free, with the API, key cache, and IndexedDB
 * modules injected or imported, so it can run from any screen and be tested
 * without a browser.
 *
 * It polls `/api/sync` from the cached cursor, decrypts each row with the
 * matching locally held server key, writes plaintext to IndexedDB, advances
 * `lastSeq`, and refreshes the channel/member mirror when `configVersion`
 * changes. It never logs a body, ciphertext, key, or envelope, and it never
 * throws from the timer loop: failures become `state.error`.
 */
export class SyncService {
  private readonly api: SyncApi;
  private readonly keys: SyncKeys;

  private state: SyncState = initialState();
  private onUpdate: ((state: SyncState) => void) | null = null;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<SyncState> | null = null;

  private readonly handleVisibilityChange = (): void => {
    this.onVisibilityChange();
  };

  constructor(api: SyncApi, keys: SyncKeys) {
    this.api = api;
    this.keys = keys;
  }

  /** The latest snapshot. Safe to read from a hook initializer. */
  getState(): SyncState {
    return this.state;
  }

  /**
   * Recomputes unread counts from IndexedDB without a network round trip. The
   * channel UI calls this after `markChannelRead` to clear a badge immediately.
   */
  async refreshUnread(): Promise<SyncState> {
    try {
      const unread = await getUnreadCounts();
      this.setState({ unread });
    } catch {
      // A local read failure leaves the previous counts in place.
    }
    return this.state;
  }

  /** One page plus any needed config refresh. Never rejects. */
  syncOnce(): Promise<SyncState> {
    return this.execute(false);
  }

  /** Pages until the server reports no more rows. Never rejects. */
  catchUp(): Promise<SyncState> {
    return this.execute(true);
  }

  /** Starts the loop and calls `onUpdate` with every state change. */
  start(onUpdate: (state: SyncState) => void): void {
    this.onUpdate = onUpdate;
    onUpdate(this.state);

    if (this.running) {
      return;
    }

    this.running = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    // Run immediately; `pollNow` schedules the next tick when it finishes.
    void this.pollNow();
  }

  /** Stops polling and removes the visibility listener. */
  stop(): void {
    this.running = false;
    this.onUpdate = null;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (typeof document !== 'undefined') {
      document.removeEventListener(
        'visibilitychange',
        this.handleVisibilityChange,
      );
    }
  }

  /**
   * Reschedules for the current visibility. Becoming visible also polls now;
   * becoming hidden only lengthens the interval, so a hidden tab stays cheap.
   */
  onVisibilityChange(): void {
    if (!this.running) {
      return;
    }

    if (this.isVisible()) {
      void this.pollNow();
    } else {
      this.scheduleNext();
    }
  }

  private execute(exhaustive: boolean): Promise<SyncState> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const run = this.run(exhaustive).finally(() => {
      this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async run(exhaustive: boolean): Promise<SyncState> {
    this.setState({ syncing: true });

    try {
      const cached = await this.loadCachedState();
      let since = cached.lastSeq;
      let configVersion = cached.configVersion;
      let channels = cached.channels;
      let members = cached.members;

      this.setState({
        syncing: true,
        lastSeq: since,
        channels,
        members,
        unread: cached.unread,
        ...(configVersion === null ? {} : { configVersion }),
      });

      const serverKeys = new Map<number, Uint8Array | null>();
      let pendingGrants = false;
      let hasMore = false;
      let configFetched = false;

      for (;;) {
        const page = await this.api.getSync(since, PAGE_SIZE);
        const stored: StoredMessage[] = [];
        let pageMax = since;

        for (const row of page.messages) {
          pageMax = Math.max(pageMax, row.seq);

          let serverKey = serverKeys.get(row.keyVersion);
          if (serverKey === undefined) {
            try {
              serverKey = await this.keys.getServerKey(row.keyVersion);
            } catch {
              // A local cache read failure is the same as a missing key here:
              // keep the row as a decrypt-failed placeholder.
              serverKey = null;
            }
            serverKeys.set(row.keyVersion, serverKey);
          }

          const message = await decryptSyncMessage(row, serverKey);
          if (message !== null) {
            stored.push(message);
          }
        }

        await putMessages(stored);

        const progressed = pageMax > since;
        if (progressed) {
          since = pageMax;
          await setLastSeq(since);
          this.setState({ syncing: true, lastSeq: since });
        }

        const cacheEmpty = channels.length === 0 || members.length === 0;
        if (page.configVersion !== configVersion || (cacheEmpty && !configFetched)) {
          const [nextChannels, nextMembers] = await Promise.all([
            this.api.getChannels(),
            this.api.getMembers(),
          ]);

          channels = [...nextChannels.channels].sort(compareChannels);
          members = [...nextMembers.members];

          await setCachedChannels(channels);
          await setCachedMembers(members);
          await setCachedConfigVersion(page.configVersion);

          configVersion = page.configVersion;
          configFetched = true;
          this.setState({
            syncing: true,
            channels,
            members,
            configVersion,
          });
        }

        pendingGrants = pendingGrants || page.grantsPending;
        hasMore = page.hasMore;

        if (!exhaustive || !page.hasMore || !progressed) {
          break;
        }
      }

      if (pendingGrants) {
        try {
          await this.keys.grantPending();
        } catch {
          // Grants are best effort. A transient failure must not stop message
          // sync; the next response with `grantsPending` retries.
        }
      }

      const unread = await getUnreadCounts();
      this.setState({
        syncing: false,
        caughtUp: !hasMore,
        unread,
        error: null,
      });
    } catch (error) {
      this.setState({
        syncing: false,
        error: classifyError(error),
      });
    }

    return this.state;
  }

  private async loadCachedState(): Promise<CachedState> {
    const [lastSeq, configVersion, channels, members, unread] =
      await Promise.all([
        getLastSeq(),
        getCachedConfigVersion(),
        getCachedChannels(),
        getCachedMembers(),
        getUnreadCounts(),
      ]);

    return { lastSeq, configVersion, channels, members, unread };
  }

  private async pollNow(): Promise<void> {
    if (!this.running) {
      return;
    }

    if (this.inFlight !== null) {
      // Never overlap polls. Reschedule so a slow poll does not end the loop.
      this.scheduleNext();
      return;
    }

    try {
      await this.catchUp();
    } finally {
      if (this.running) {
        this.scheduleNext();
      }
    }
  }

  private scheduleNext(): void {
    if (!this.running) {
      return;
    }

    if (this.timer !== null) {
      clearTimeout(this.timer);
    }

    const interval = this.isVisible()
      ? POLL_INTERVAL_VISIBLE_MS
      : POLL_INTERVAL_HIDDEN_MS;

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pollNow();
    }, interval);
  }

  private isVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }

  private setState(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    this.onUpdate?.(this.state);
  }
}
