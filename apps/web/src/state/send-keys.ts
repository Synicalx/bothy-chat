// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { KeyStatus } from '../keys/types';
import type { SendKeys } from '../messages/sender';

/**
 * The device-side half of the outbox key adapter.
 *
 * The sender asks for the held version, then for that server key, encrypts at
 * send time, and calls `refresh` after a rotation. This module is the thin
 * adapter over the local key cache and `KeyService`; it contains no crypto and
 * never logs a version, key, or bundle.
 */
export interface SendKeysDeps {
  /** Highest server key version cached locally, or null when none is held. */
  getCachedKeyVersion(): Promise<number | null>;
  getServerKey(version: number): Promise<Uint8Array | null>;
  refresh(privateKeyBundle: Uint8Array | null): Promise<KeyStatus>;
  /** The in-memory private bundle, or null on a session-only reload. */
  getPrivateKeyBundle(): Uint8Array | null;
  onStatus(status: KeyStatus): void;
  /** A newer seal exists and this device has no bundle to open it. */
  onNeedsUnlock(): void;
}

export function createSendKeys(deps: SendKeysDeps): SendKeys {
  return {
    async getKeyVersion(): Promise<number> {
      return (await deps.getCachedKeyVersion()) ?? 0;
    },

    getServerKey(version: number): Promise<Uint8Array | null> {
      return deps.getServerKey(version);
    },

    async refresh(): Promise<void> {
      const privateKeyBundle = deps.getPrivateKeyBundle();
      const status = await deps.refresh(privateKeyBundle);
      deps.onStatus(status);

      if (status.needsUnlock && privateKeyBundle === null) {
        deps.onNeedsUnlock();
      }
    },
  };
}
