// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MessageEnvelope } from '@bothy/shared/envelope';

import type { StoredOutboxItem } from '../db/idb';
import type { OutboxSender, OutboxState } from '../messages/sender';
import type { SyncService, SyncState } from '../sync/service';

/**
 * The polling transport behind one signed-in session.
 *
 * It wraps the sync loop and the outbox sender, and gives the UI a single
 * send/subscribe surface. `send` writes the plaintext envelope to the outbox
 * (so it can render pending immediately) and then drains; polling delivers
 * everyone else's messages through sync.
 *
 * React-free: the UI owns one instance per session.
 */

export interface TransportState {
  readonly sync: SyncState;
  readonly outbox: OutboxState;
}

export interface Transport {
  send(envelope: MessageEnvelope): Promise<void>;
  subscribe(listener: (state: TransportState) => void): () => void;
  start(): void;
  stop(): void;
}

/** The structural slice of `SyncService` the transport drives. */
export interface TransportSync {
  getState(): SyncState;
  start(onUpdate: (state: SyncState) => void): void;
  stop(): void;
}

/** The structural slice of `OutboxSender` the transport drives. */
export interface TransportOutbox {
  getState(): OutboxState;
  enqueue(envelope: MessageEnvelope): Promise<StoredOutboxItem>;
  drain(): Promise<OutboxState>;
  start(onUpdate: (state: OutboxState) => void): void;
  stop(): void;
}

export class PollingTransport implements Transport {
  private readonly sync: TransportSync;
  private readonly outbox: TransportOutbox;

  private syncState: SyncState;
  private outboxState: OutboxState;
  private readonly listeners = new Set<(state: TransportState) => void>();
  private started = false;

  private readonly handleSync = (state: SyncState): void => {
    this.syncState = state;
    this.emit();
  };

  private readonly handleOutbox = (state: OutboxState): void => {
    this.outboxState = state;
    this.emit();
  };

  constructor(sync: TransportSync, outbox: TransportOutbox) {
    this.sync = sync;
    this.outbox = outbox;
    this.syncState = sync.getState();
    this.outboxState = outbox.getState();
  }

  /** The latest snapshot. */
  getState(): TransportState {
    return { sync: this.syncState, outbox: this.outboxState };
  }

  /**
   * Enqueues the envelope, publishes the pending state immediately, then
   * drains. The plaintext envelope sits in local storage only; encryption
   * happens at send time so a rotation can re-encrypt it.
   */
  async send(envelope: MessageEnvelope): Promise<void> {
    await this.outbox.enqueue(envelope);
    this.outboxState = this.outbox.getState();
    this.emit();

    await this.outbox.drain();
    // A poll may already have been in flight when the envelope was enqueued;
    // that drain would not include the new row. One more pass after it settles
    // sends the message now instead of waiting for the next poll tick.
    await this.outbox.drain();

    this.outboxState = this.outbox.getState();
    this.emit();
  }

  /** Subscribes and immediately receives the current snapshot. */
  subscribe(listener: (state: TransportState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts both loops. Idempotent. */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.sync.start(this.handleSync);
    this.outbox.start(this.handleOutbox);
  }

  /** Stops both loops. */
  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.sync.stop();
    this.outbox.stop();
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}

/**
 * Concrete wiring helper. Kept separate so the class above stays easy to stub
 * in tests while remaining the exact production shape.
 */
export function createPollingTransport(
  sync: SyncService,
  sender: OutboxSender,
): PollingTransport {
  return new PollingTransport(sync, sender);
}
