// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { SendMessageRequest, SendMessageResponse } from '@bothy/shared';
import {
  OUTBOX_RETRY_BASE_MS,
  OUTBOX_RETRY_MAX_MS,
  POLL_INTERVAL_HIDDEN_MS,
  POLL_INTERVAL_VISIBLE_MS,
} from '@bothy/shared/config';
import type { MessageEnvelope } from '@bothy/shared/envelope';

import { ApiClientError } from '../api/transport';
import type {
  OutboxError,
  StoredMessage,
  StoredOutboxItem,
} from '../db/idb';
import { encryptEnvelope } from './build';
import {
  addOutboxItem,
  getOutboxItem,
  listOutboxItems,
  removeOutboxItem,
  updateOutboxAttempt,
} from './outbox';
import { putMessages } from './store';

/**
 * The send API the outbox needs. `src/api/endpoints.ts` satisfies it.
 */
export interface SendApi {
  sendMessage(input: SendMessageRequest): Promise<SendMessageResponse>;
}

/**
 * Server-key access for encryption at send time. In production this is a thin
 * adapter over `KeyService`; tests inject a plain object.
 */
export interface SendKeys {
  /** The highest server key version this device holds, from the local cache. */
  getKeyVersion(): Promise<number>;
  getServerKey(version: number): Promise<Uint8Array | null>;
  /** Called after `key_rotation_required`; fetches and opens the new seal. */
  refresh(): Promise<void>;
}

export interface OutboxState {
  readonly items: readonly StoredOutboxItem[];
  readonly sending: boolean;
  readonly needsUnlock: boolean;
  readonly lastError: 'network' | 'unauthorized' | null;
}

type SendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'failed'; readonly error: unknown };

function apiErrorCode(error: unknown): string | null {
  return error instanceof ApiClientError && error.kind === 'api'
    ? (error.code ?? null)
    : null;
}

function isApiCode(error: unknown, code: string): boolean {
  return apiErrorCode(error) === code;
}

/**
 * Retry delay from the Architecture: 1s, 2s, 4s, ... capped at 60s. `attempts`
 * is the count after incrementing, so the first failure waits the base delay.
 */
function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(
    OUTBOX_RETRY_BASE_MS * 2 ** exponent,
    OUTBOX_RETRY_MAX_MS,
  );
}

function initialState(): OutboxState {
  return {
    items: [],
    sending: false,
    needsUnlock: false,
    lastError: null,
  };
}

/**
 * The plaintext outbox sender, React-free.
 *
 * `enqueue` only writes the plaintext envelope so the UI can render it pending
 * immediately. `drain` encrypts each due row with the key held *now*, sends it,
 * and moves it into local history. A key rotation mid-queue therefore
 * re-encrypts the same plaintext instead of losing the message.
 *
 * One drain runs at a time. It never throws from the timer loop: failures land
 * in `OutboxState.lastError` or on the row's `lastError`. It never logs an
 * envelope, ciphertext, key, or plaintext.
 */
export class OutboxSender {
  private readonly api: SendApi;
  private readonly keys: SendKeys;

  private state: OutboxState = initialState();
  private onUpdate: ((state: OutboxState) => void) | null = null;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<OutboxState> | null = null;

  private readonly handleVisibilityChange = (): void => {
    this.onVisibilityChange();
  };

  private readonly handleOnline = (): void => {
    if (this.running) {
      void this.loopNow();
    }
  };

  constructor(api: SendApi, keys: SendKeys) {
    this.api = api;
    this.keys = keys;
  }

  /** The latest snapshot. Safe to read from a hook initializer. */
  getState(): OutboxState {
    return this.state;
  }

  /**
   * Writes the plaintext envelope to the outbox. It is not encrypted or sent
   * here; the transport calls `drain` immediately after so the pending row can
   * render right away.
   */
  async enqueue(envelope: MessageEnvelope): Promise<StoredOutboxItem> {
    const item = await addOutboxItem({ envelope });
    this.setState({ items: await listOutboxItems() });
    return item;
  }

  /** Drains every due row once. Concurrent callers share the same run. */
  drain(): Promise<OutboxState> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const run = this.runDrain().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  /** Makes one row due now, clears its error, then drains. */
  async retry(id: string): Promise<OutboxState> {
    const item = await getOutboxItem(id);
    if (item !== null) {
      await updateOutboxAttempt(id, item.attempts, 0);
    }
    this.setState({ items: await listOutboxItems() });
    return this.drain();
  }

  /** Starts the drain loop and calls `onUpdate` with every state change. */
  start(onUpdate: (state: OutboxState) => void): void {
    this.onUpdate = onUpdate;
    onUpdate(this.state);

    if (this.running) {
      return;
    }

    this.running = true;
    if (typeof document !== 'undefined') {
      document.addEventListener(
        'visibilitychange',
        this.handleVisibilityChange,
      );
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
    }

    void this.loopNow();
  }

  /** Stops the loop and removes the browser listeners. */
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
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
    }
  }

  /**
   * Reschedules for the current visibility. Becoming visible drains at once;
   * becoming hidden only lengthens the interval.
   */
  onVisibilityChange(): void {
    if (!this.running) {
      return;
    }

    if (this.isVisible()) {
      void this.loopNow();
    } else {
      this.scheduleNext();
    }
  }

  private async runDrain(): Promise<OutboxState> {
    this.setState({ sending: true });

    let sentAny = false;
    let unauthorized = false;
    let networkError = false;
    let needsUnlock = false;

    try {
      const items = await listOutboxItems();
      const now = Date.now();
      const due = items.filter((item) => item.nextAttemptAt <= now);

      if (due.length === 0) {
        this.setState({ items, sending: false, needsUnlock: false });
        return this.state;
      }

      let keyVersion = await this.keys.getKeyVersion();
      let serverKey =
        keyVersion >= 1 ? await this.keys.getServerKey(keyVersion) : null;

      if (serverKey === null) {
        // The UI must ask for the password before queued rows can go out.
        this.setState({ items, sending: false, needsUnlock: true });
        return this.state;
      }

      this.setState({ items, sending: true, needsUnlock: false });

      for (const item of due) {
        let outcome = await this.attempt(item, keyVersion, serverKey);

        if (
          outcome.kind === 'failed' &&
          isApiCode(outcome.error, 'key_rotation_required')
        ) {
          // A rotation landed after this device read its key. Fetch the new
          // seal, then encrypt the same plaintext again under the new version.
          try {
            await this.keys.refresh();
            const refreshedVersion = await this.keys.getKeyVersion();
            const refreshedKey =
              refreshedVersion >= 1
                ? await this.keys.getServerKey(refreshedVersion)
                : null;

            if (refreshedKey === null) {
              needsUnlock = true;
              this.setState({ sending: false, needsUnlock: true });
              break;
            }

            keyVersion = refreshedVersion;
            serverKey = refreshedKey;
            this.setState({ needsUnlock: false });
            outcome = await this.attempt(item, keyVersion, serverKey);
          } catch (refreshError) {
            outcome = { kind: 'failed', error: refreshError };
          }
        }

        if (outcome.kind === 'sent') {
          sentAny = true;
          continue;
        }

        const code = apiErrorCode(outcome.error);

        if (code === 'unauthorized') {
          // The session is gone. Keep every row queued and stop.
          unauthorized = true;
          break;
        }

        if (code === 'channel_archived') {
          // Terminal for automatic sends. The UI can offer retry or remove.
          await this.markTerminal(item, 'channel_archived');
          continue;
        }

        if (code === 'payload_too_large' || code === 'bad_request') {
          // Re-encrypting the same plaintext will never make these pass. Keep
          // the row for the user to remove or edit, but stop the retry loop.
          await this.markTerminal(item, 'other');
          continue;
        }

        // network, rate_limited, internal, invalid_response, or a second
        // key_rotation_required. Back off; stop rather than hammer the server.
        const attempts = item.attempts + 1;
        const nextAttemptAt = Date.now() + retryDelayMs(attempts);
        const lastError: OutboxError =
          code === 'key_rotation_required' ? 'key_rotation_required' : 'network';

        try {
          await updateOutboxAttempt(item.id, attempts, nextAttemptAt, lastError);
        } catch {
          // A local write failure leaves the row untouched; it retries later.
        }

        if (lastError === 'network') {
          networkError = true;
        }
        break;
      }
    } catch {
      // Local storage or key-cache failure. Never crash the loop; the timer
      // retries and the previous state stands.
      this.setState({ sending: false });
      return this.state;
    }

    const latest = await listOutboxItems();
    this.setState({
      items: latest,
      sending: false,
      ...(needsUnlock ? { needsUnlock: true } : {}),
      ...(unauthorized
        ? { lastError: 'unauthorized' as const }
        : networkError
          ? { lastError: 'network' as const }
          : sentAny
            ? { lastError: null }
            : {}),
    });

    return this.state;
  }

  /** One encrypt-and-send attempt. Errors are classified by the caller. */
  private async attempt(
    item: StoredOutboxItem,
    keyVersion: number,
    serverKey: Uint8Array,
  ): Promise<SendOutcome> {
    try {
      // Encrypt now, not at enqueue: this is the rotation-safety property.
      const ciphertext = await encryptEnvelope(serverKey, item.envelope);
      const response = await this.api.sendMessage({
        id: item.envelope.id,
        channelId: item.envelope.channelId,
        keyVersion,
        ciphertext,
      });
      await this.recordSent(item, response);
      return { kind: 'sent' };
    } catch (error) {
      return { kind: 'failed', error };
    }
  }

  /**
   * Moves a sent row from the outbox into local history. The sync loop does not
   * advance `lastSeq` here; the next poll fetches the same row and overwrites it
   * idempotently by `seq`.
   */
  private async recordSent(
    item: StoredOutboxItem,
    response: SendMessageResponse,
  ): Promise<void> {
    const message: StoredMessage = {
      seq: response.seq,
      id: item.envelope.id,
      channelId: item.envelope.channelId,
      senderId: item.envelope.senderId,
      keyVersion: response.keyVersion,
      sentAt: item.envelope.sentAt,
      kind: item.envelope.kind,
      text: item.envelope.text ?? null,
      media: item.envelope.media ?? null,
      gif: item.envelope.gif ?? null,
      status: 'sent',
    };

    await removeOutboxItem(item.id);
    await putMessages([message]);
  }

  /**
   * Terminal errors never retry automatically. `nextAttemptAt` is pushed to the
   * far future so the drain skips the row; `retry` can still make it due.
   */
  private async markTerminal(
    item: StoredOutboxItem,
    error: OutboxError,
  ): Promise<void> {
    try {
      await updateOutboxAttempt(
        item.id,
        item.attempts + 1,
        Number.MAX_SAFE_INTEGER,
        error,
      );
    } catch {
      // Leave the row in place; a manual retry is still possible.
    }
  }

  private async loopNow(): Promise<void> {
    if (!this.running) {
      return;
    }

    try {
      await this.drain();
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

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.loopNow();
    }, this.nextDelayMs());
  }

  /**
   * Wake at the earliest queued retry, or at the normal poll interval when
   * nothing is waiting. This keeps the 1s/2s/4s/60s backoff exact instead of
   * rounding every retry up to the 5s visible poll.
   */
  private nextDelayMs(): number {
    const interval = this.isVisible()
      ? POLL_INTERVAL_VISIBLE_MS
      : POLL_INTERVAL_HIDDEN_MS;

    // A drain that stopped for a password or a dead session must not spin.
    if (this.state.needsUnlock || this.state.lastError === 'unauthorized') {
      return interval;
    }

    const now = Date.now();
    let earliest = Number.POSITIVE_INFINITY;

    for (const item of this.state.items) {
      if (item.nextAttemptAt >= Number.MAX_SAFE_INTEGER) {
        continue;
      }
      if (item.nextAttemptAt <= now) {
        // After a network failure the drain intentionally stopped; wait for
        // this item's backoff instead of retrying every queued row at once.
        if (this.state.lastError === 'network') {
          continue;
        }
        return 0;
      }
      earliest = Math.min(earliest, item.nextAttemptAt - now);
    }

    return Math.min(interval, earliest);
  }

  private isVisible(): boolean {
    return (
      typeof document === 'undefined' || document.visibilityState !== 'hidden'
    );
  }

  private setState(patch: Partial<OutboxState>): void {
    this.state = { ...this.state, ...patch };
    this.onUpdate?.(this.state);
  }
}
