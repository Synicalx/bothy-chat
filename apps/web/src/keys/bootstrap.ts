// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { RotateSeal } from '@bothy/shared';
import { KEY_SUITE, MAX_SEALS_PER_REQUEST } from '@bothy/shared/config';

import * as endpointsApi from '../api/endpoints';
import { setCachedKeyVersion, setCachedServerKey } from '../db/key-store';
import { generateServerKey, sealForAccount } from './material';
import { KeyServiceError } from './service';

/**
 * Creates server key version 1 when the bootstrap admin signs in.
 *
 * Version 0 has no key to prove possession of, so the server accepts a single
 * `0 -> 1` rotation from an active admin. Every active member is sealed to,
 * which at bootstrap is the caller and anyone else who joined before the key
 * existed. The generated key is cached locally and returned for the caller.
 *
 * Returns `null` when no bootstrap is needed. Key bytes are never logged and
 * never included in an error.
 */
export async function bootstrapFirstKey(
  accountId: number,
  role: 'admin' | 'member',
  serverKeyVersion: number,
): Promise<Uint8Array | null> {
  if (serverKeyVersion !== 0 || role !== 'admin') {
    return null;
  }

  const pending = await endpointsApi.getKeysPending();
  if (
    pending.members.length === 0 ||
    !pending.members.some((member) => member.id === accountId)
  ) {
    throw new KeyServiceError('account_unknown');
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
      keyVersion: 1,
      accountId: member.id,
    });
    seals.push({ accountId: member.id, sealedKey });
  }

  await endpointsApi.rotateKeys(0, 1, seals);
  await setCachedServerKey(1, serverKey);
  await setCachedKeyVersion(1);

  return serverKey;
}
