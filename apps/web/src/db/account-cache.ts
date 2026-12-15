// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { clearLocalData } from './clear';
import { getCachedAccountId, setCachedAccountId } from './key-store';

/**
 * Bind the local IndexedDB cache to one account.
 *
 * Messages, channels, members, read state, the plaintext outbox, cached media,
 * and cached server keys are intentionally shared stores, so signing into a
 * different account on the same browser must wipe them before the new session
 * starts. Staying on the same account preserves the cache for fast re-login.
 */
export async function prepareAccountCache(accountId: number): Promise<void> {
  if (!Number.isSafeInteger(accountId) || accountId < 1) {
    throw new RangeError('Invalid account id');
  }

  const cachedAccountId = await getCachedAccountId();
  if (cachedAccountId !== accountId) {
    await clearLocalData();
  }
  await setCachedAccountId(accountId);
}
