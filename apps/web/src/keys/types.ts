// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { RotationState } from '@bothy/shared';

/** One server key version held in the local cache. */
export interface CachedServerKey {
  readonly version: number;
  readonly key: Uint8Array;
}

/**
 * The cache surface the key service depends on. IndexedDB and the in-memory
 * test store both implement it, so the service never touches storage directly.
 */
export interface KeyCache {
  getCachedServerKey(version: number): Promise<Uint8Array | null>;
  setCachedServerKey(version: number, key: Uint8Array): Promise<void>;
  listCachedServerKeys(): Promise<CachedServerKey[]>;
  getCachedKeyVersion(): Promise<number | null>;
  setCachedKeyVersion(version: number): Promise<void>;
  getCachedAccountId(): Promise<number | null>;
  setCachedAccountId(id: number): Promise<void>;
  /** Removes server keys and the held-version marker. Leaves accountId alone. */
  clearKeyCache(): Promise<void>;
}

/**
 * Internal routing state. Key versions are numbers for the client only and are
 * never rendered as user-facing text.
 */
export interface KeyStatus {
  /** Highest server key version held locally, or 0 when none is held. */
  readonly keyVersion: number;
  /** The version the server currently uses. */
  readonly serverKeyVersion: number;
  readonly rotationState: RotationState;
  readonly hasKeys: boolean;
  /** The server has a seal this client cannot open without the private bundle. */
  readonly needsUnlock: boolean;
}
