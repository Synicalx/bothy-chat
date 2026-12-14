// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it, vi } from 'vitest';

import type { MessageEnvelope } from '@bothy/shared/envelope';

import type { StoredOutboxItem } from '../db/idb';
import type { OutboxState } from '../messages/sender';
import { buildTextEnvelope } from '../messages/build';
import type { SyncState } from '../sync/service';
import {
  PollingTransport,
  type TransportOutbox,
  type TransportSync,
} from './polling';

const SENT_AT = '2026-12-11T09:00:00.000Z';

function message(): MessageEnvelope {
  return buildTextEnvelope({
    channelId: 2,
    senderId: 1,
    text: 'hello',
    id: 'b3f1c0de-0000-4000-8000-000000000000',
    sentAt: SENT_AT,
  });
}

function syncState(): SyncState {
  return {
    syncing: false,
    caughtUp: false,
    lastSeq: 0,
    configVersion: 0,
    channels: [],
    members: [],
    unread: new Map(),
    error: null,
  };
}

function outboxState(
  items: readonly StoredOutboxItem[] = [],
): OutboxState {
  return {
    items,
    sending: false,
    needsUnlock: false,
    lastError: null,
  };
}

interface TestSync extends TransportSync {
  getState: ReturnType<typeof vi.fn<TransportSync['getState']>>;
  start: ReturnType<typeof vi.fn<TransportSync['start']>>;
  stop: ReturnType<typeof vi.fn<TransportSync['stop']>>;
}

interface TestOutbox extends TransportOutbox {
  getState: ReturnType<typeof vi.fn<TransportOutbox['getState']>>;
  enqueue: ReturnType<typeof vi.fn<TransportOutbox['enqueue']>>;
  drain: ReturnType<typeof vi.fn<TransportOutbox['drain']>>;
  start: ReturnType<typeof vi.fn<TransportOutbox['start']>>;
  stop: ReturnType<typeof vi.fn<TransportOutbox['stop']>>;
}

function createHarness(): {
  readonly sync: TestSync;
  readonly outbox: TestOutbox;
  readonly states: OutboxState[];
  readonly pending: StoredOutboxItem[];
} {
  const pending: StoredOutboxItem[] = [];
  const states: OutboxState[] = [];

  const sync: TestSync = {
    getState: vi.fn<TransportSync['getState']>(() => syncState()),
    start: vi.fn<TransportSync['start']>(),
    stop: vi.fn<TransportSync['stop']>(),
  };

  const outbox: TestOutbox = {
    getState: vi.fn<TransportOutbox['getState']>(() => outboxState([...pending])),
    enqueue: vi.fn<TransportOutbox['enqueue']>(async (envelope) => {
      const item: StoredOutboxItem = {
        id: envelope.id,
        channelId: envelope.channelId,
        envelope,
        attempts: 0,
        nextAttemptAt: 0,
        createdAt: envelope.sentAt,
      };
      pending.push(item);
      return item;
    }),
    drain: vi.fn<TransportOutbox['drain']>(async () => {
      pending.length = 0;
      return outboxState();
    }),
    start: vi.fn<TransportOutbox['start']>((onUpdate) => {
      states.push(outboxState([...pending]));
      onUpdate(outboxState([...pending]));
    }),
    stop: vi.fn<TransportOutbox['stop']>(),
  };

  return { sync, outbox, states, pending };
}

describe('PollingTransport', () => {
  it('enqueues, publishes the pending state, then drains', async () => {
    const { sync, outbox, pending } = createHarness();
    const transport = new PollingTransport(sync, outbox);
    const seen: number[] = [];

    transport.subscribe((state) => {
      seen.push(state.outbox.items.length);
    });

    // Subscribe delivers the current (empty) snapshot.
    expect(seen).toEqual([0]);

    await transport.send(message());

    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(outbox.drain).toHaveBeenCalledTimes(2);
    // The subscriber saw the pending row before the drain cleared it.
    expect(seen).toContain(1);
    expect(pending).toEqual([]);
  });

  it('drains again so a row enqueued during an in-flight drain is sent now', async () => {
    const { sync, outbox, pending } = createHarness();
    let drains = 0;
    outbox.drain.mockImplementation(async () => {
      drains += 1;
      if (drains === 2) {
        pending.length = 0;
      }
      return outboxState([...pending]);
    });

    const transport = new PollingTransport(sync, outbox);
    await transport.send(message());

    expect(outbox.drain).toHaveBeenCalledTimes(2);
    expect(pending).toEqual([]);
  });

  it('does not drain when enqueue fails', async () => {
    const { sync, outbox } = createHarness();
    outbox.enqueue.mockRejectedValueOnce(new Error('storage failed'));
    const transport = new PollingTransport(sync, outbox);

    await expect(transport.send(message())).rejects.toThrow('storage failed');
    expect(outbox.drain).not.toHaveBeenCalled();
  });

  it('subscribes and unsubscribes', async () => {
    const { sync, outbox } = createHarness();
    const transport = new PollingTransport(sync, outbox);
    const listener = vi.fn();

    const unsubscribe = transport.subscribe(listener);
    expect(listener).toHaveBeenCalledTimes(1);

    await transport.send(message());
    const calls = listener.mock.calls.length;
    expect(calls).toBeGreaterThan(1);

    unsubscribe();
    await transport.send(message());
    expect(listener).toHaveBeenCalledTimes(calls);
  });

  it('starts and stops both loops exactly once', () => {
    const { sync, outbox } = createHarness();
    const transport = new PollingTransport(sync, outbox);

    transport.start();
    transport.start();
    expect(sync.start).toHaveBeenCalledTimes(1);
    expect(outbox.start).toHaveBeenCalledTimes(1);

    transport.stop();
    transport.stop();
    expect(sync.stop).toHaveBeenCalledTimes(1);
    expect(outbox.stop).toHaveBeenCalledTimes(1);
  });

  it('publishes sync and outbox changes to subscribers', () => {
    const { sync, outbox } = createHarness();
    const transport = new PollingTransport(sync, outbox);
    const listener = vi.fn();

    transport.subscribe(listener);
    transport.start();

    const syncUpdate = sync.start.mock.calls[0]?.[0];
    const outboxUpdate = outbox.start.mock.calls[0]?.[0];
    expect(syncUpdate).toBeDefined();
    expect(outboxUpdate).toBeDefined();

    syncUpdate?.(syncState());
    outboxUpdate?.(outboxState());

    expect(listener).toHaveBeenCalledTimes(4);
  });
});
