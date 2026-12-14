// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  GrantSeal,
  GrantSealsResponse,
  KeysPendingResponse,
  KeysResponse,
  RotateKeysResponse,
  RotateSeal,
} from '@bothy/shared';
import { KEY_SUITE, MAX_SEALS_PER_REQUEST } from '@bothy/shared/config';

import { ApiClientError } from '../api/transport';
import { generateServerKey, openServerKey, sealForAccount } from './material';
import type { KeyCache, KeyStatus } from './types';

export type { CachedServerKey, KeyCache, KeyStatus } from './types';

/**
 * The key API surface the service needs. `src/api/endpoints.ts` satisfies it,
 * and tests inject a plain object with the same methods.
 */
export interface KeysApi {
  getKeys(): Promise<KeysResponse>;
  getKeysPending(): Promise<KeysPendingResponse>;
  grantKeys(seals: readonly GrantSeal[]): Promise<GrantSealsResponse>;
  rotateKeys(
    fromVersion: number,
    toVersion: number,
    seals: readonly RotateSeal[],
  ): Promise<RotateKeysResponse>;
}

export type KeyServiceErrorCode =
  | 'account_unknown'
  | 'too_many_members'
  | 'unsupported_suite'
  | 'bad_poll_interval'
  | 'aborted';

const ERROR_MESSAGES: Record<KeyServiceErrorCode, string> = {
  account_unknown: 'Account id is not cached',
  too_many_members: 'Too many members for one rotation',
  unsupported_suite: 'Unsupported key suite',
  bad_poll_interval: 'Invalid poll interval',
  aborted: 'Waiting was aborted',
};

export class KeyServiceError extends Error {
  readonly code: KeyServiceErrorCode;

  constructor(code: KeyServiceErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'KeyServiceError';
    this.code = code;
  }
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'conflict'
  );
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new KeyServiceError('aborted'));
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      reject(new KeyServiceError('aborted'));
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Server key lifecycle for the browser. Opens grants, fills missing grants,
 * and claims the next version when the server reports a pending rotation.
 *
 * The service is React-free and takes its storage and API as dependencies, so
 * the UI can drive it from a login, unlock, waiting, or timer effect. Key
 * versions returned in `KeyStatus` are for internal routing only and must never
 * be rendered.
 */
export class KeyService {
  private readonly api: KeysApi;
  private readonly cache: KeyCache;

  constructor(api: KeysApi, cache: KeyCache) {
    this.api = api;
    this.cache = cache;
  }

  /** Loads the current key state and opens any uncached seals. */
  async hydrate(privateKeyBundle: Uint8Array | null): Promise<KeyStatus> {
    return this.applyKeys(await this.api.getKeys(), privateKeyBundle);
  }

  /** Same as `hydrate`; named for callers that poll on a timer. */
  async refresh(privateKeyBundle: Uint8Array | null): Promise<KeyStatus> {
    return this.applyKeys(await this.api.getKeys(), privateKeyBundle);
  }

  /**
   * Claims the next key version when the server reports `pending`. Only acts
   * when this client already holds the current server version.
   *
   * A conflict means another client won: refresh, adopt the winner's seal, and
   * retry at most once if the server is still pending. It never spins.
   */
  async rotateIfPending(
    privateKeyBundle: Uint8Array | null,
  ): Promise<KeyStatus> {
    let status = await this.refresh(privateKeyBundle);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (status.rotationState !== 'pending') {
        return status;
      }
      if (status.serverKeyVersion < 1) {
        return status;
      }
      if (status.keyVersion < status.serverKeyVersion) {
        // A stale client must fetch the current seal before claiming a newer
        // version. The server enforces possession too.
        return status;
      }

      try {
        return await this.performRotation(status);
      } catch (error) {
        if (!isConflict(error)) {
          throw error;
        }
        status = await this.refresh(privateKeyBundle);
      }
    }

    return status;
  }

  /**
   * Seals every held version to every member missing it. Existing seals are
   * skipped by the server, so this is safe to run from several clients.
   */
  async grantPending(): Promise<{ written: number; skipped: number }> {
    const held = await this.cache.listCachedServerKeys();
    if (held.length === 0) {
      return { written: 0, skipped: 0 };
    }

    const keyByVersion = new Map<number, Uint8Array>();
    for (const item of held) {
      keyByVersion.set(item.version, item.key);
    }

    const pending = await this.api.getKeysPending();
    const seals: GrantSeal[] = [];

    for (const member of pending.members) {
      const seen = new Set<number>();
      for (const version of member.missingVersions) {
        if (seen.has(version)) {
          continue;
        }
        seen.add(version);

        const key = keyByVersion.get(version);
        if (key === undefined) {
          continue;
        }

        const sealedKey = await sealForAccount({
          serverKey: key,
          publicKeyBase64: member.publicKey,
          keyVersion: version,
          accountId: member.id,
        });
        seals.push({ accountId: member.id, keyVersion: version, sealedKey });
      }
    }

    let written = 0;
    let skipped = 0;

    for (let index = 0; index < seals.length; index += MAX_SEALS_PER_REQUEST) {
      const batch = seals.slice(index, index + MAX_SEALS_PER_REQUEST);
      const result = await this.api.grantKeys(batch);
      written += result.written;
      skipped += result.skipped;
    }

    return { written, skipped };
  }

  /**
   * One idempotent maintenance pass: refresh, rotate if pending, grant, then
   * refresh again if a grant was written. Safe to call on a timer.
   */
  async maintain(privateKeyBundle: Uint8Array | null): Promise<KeyStatus> {
    let status = await this.refresh(privateKeyBundle);

    if (status.rotationState === 'pending') {
      status = await this.rotateIfPending(privateKeyBundle);
    }

    const grant = await this.grantPending();
    if (grant.written > 0) {
      status = await this.refresh(privateKeyBundle);
    }

    return status;
  }

  /**
   * Polls until at least one server key is available and opened. With no
   * private bundle, resolves once the server has a seal this client cannot
   * open, which is the UI's cue to ask for the password.
   */
  async waitForGrant(
    privateKeyBundle: Uint8Array | null,
    pollMs: number,
    signal?: AbortSignal,
  ): Promise<KeyStatus> {
    if (!Number.isFinite(pollMs) || pollMs <= 0) {
      throw new KeyServiceError('bad_poll_interval');
    }

    for (;;) {
      if (signal?.aborted) {
        throw new KeyServiceError('aborted');
      }

      const status = await this.refresh(privateKeyBundle);
      const granted =
        privateKeyBundle === null
          ? status.hasKeys || status.needsUnlock
          : status.hasKeys;
      if (granted) {
        return status;
      }

      await delay(pollMs, signal);
    }
  }

  /** Whether this client holds a key for a version, for a send-side retry. */
  async hasServerKey(version: number): Promise<boolean> {
    return (await this.cache.getCachedServerKey(version)) !== null;
  }

  async getServerKey(version: number): Promise<Uint8Array | null> {
    return this.cache.getCachedServerKey(version);
  }

  private async performRotation(status: KeyStatus): Promise<KeyStatus> {
    const fromVersion = status.serverKeyVersion;
    const toVersion = fromVersion + 1;

    const pending = await this.api.getKeysPending();
    if (pending.members.length === 0) {
      return status;
    }
    if (pending.members.length > MAX_SEALS_PER_REQUEST) {
      throw new KeyServiceError('too_many_members');
    }

    const serverKey = generateServerKey();
    const seals: RotateSeal[] = [];

    for (const member of pending.members) {
      if (member.keySuite !== KEY_SUITE) {
        throw new KeyServiceError('unsupported_suite');
      }

      const sealedKey = await sealForAccount({
        serverKey,
        publicKeyBase64: member.publicKey,
        keyVersion: toVersion,
        accountId: member.id,
      });
      seals.push({ accountId: member.id, sealedKey });
    }

    const result = await this.api.rotateKeys(fromVersion, toVersion, seals);
    await this.cache.setCachedServerKey(toVersion, serverKey);
    await this.cache.setCachedKeyVersion(toVersion);

    return {
      keyVersion: toVersion,
      serverKeyVersion: result.keyVersion,
      rotationState: result.rotationState,
      hasKeys: true,
      needsUnlock: false,
    };
  }

  private async applyKeys(
    keys: KeysResponse,
    privateKeyBundle: Uint8Array | null,
  ): Promise<KeyStatus> {
    const cached = new Map<number, Uint8Array>();
    for (const item of await this.cache.listCachedServerKeys()) {
      cached.set(item.version, item.key);
    }

    let highest = 0;
    for (const version of cached.keys()) {
      highest = Math.max(highest, version);
    }

    let needsUnlock = false;

    if (privateKeyBundle === null) {
      needsUnlock = keys.seals.some((seal) => !cached.has(seal.keyVersion));
    } else {
      const missing = keys.seals.filter((seal) => !cached.has(seal.keyVersion));
      if (missing.length > 0) {
        const accountId = await this.requireAccountId();

        for (const seal of missing) {
          try {
            const opened = await openServerKey({
              sealedKeyBase64: seal.sealedKey,
              privateKeyBundle,
              keyVersion: seal.keyVersion,
              accountId,
            });
            await this.cache.setCachedServerKey(seal.keyVersion, opened);
            cached.set(seal.keyVersion, opened);
            highest = Math.max(highest, seal.keyVersion);
          } catch {
            // A seal this bundle cannot open (for example a stale grant from a
            // previous bundle) is not fatal. Report unlock rather than crash.
            needsUnlock = true;
          }
        }
      }
    }

    if (highest > 0) {
      await this.cache.setCachedKeyVersion(highest);
    }

    return {
      keyVersion: highest,
      serverKeyVersion: keys.keyVersion,
      rotationState: keys.rotationState,
      hasKeys: highest > 0,
      needsUnlock,
    };
  }

  private async requireAccountId(): Promise<number> {
    const accountId = await this.cache.getCachedAccountId();
    if (accountId === null) {
      throw new KeyServiceError('account_unknown');
    }
    return accountId;
  }
}
