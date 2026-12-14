// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { PUSH_FANOUT_MAX } from '@bothy/shared/config';

import { listActivePushSubscriptionsExcept } from '../db';
import type { PushSubscriptionRow } from '../db';
import type { AuthContext } from '../routes/auth';
import { createVapidSigner, sendPush } from './vapid';

/**
 * Notify active subscribers about a new message with empty Web Push requests.
 *
 * The fan-out is deliberately bounded at `PUSH_FANOUT_MAX` (40) one-way fetches
 * per message. That leaves headroom under the free-plan 50-subrequest ceiling
 * for the message's own D1 work, and push is best effort: the message is already
 * stored and the response is not delayed or failed by a provider error. The
 * sender is excluded and disabled accounts are filtered by the query.
 */
export async function sendPushFanOut(
  ctx: AuthContext,
  senderId: number,
): Promise<void> {
  if (!ctx.config.pushEnabled) {
    return;
  }

  const signer = await createVapidSigner(ctx.config);
  if (signer === null) {
    return;
  }

  let subscriptions: PushSubscriptionRow[];
  try {
    subscriptions = await listActivePushSubscriptionsExcept(
      ctx.db,
      senderId,
      PUSH_FANOUT_MAX,
    );
  } catch {
    return;
  }

  await Promise.allSettled(
    subscriptions.map((subscription) =>
      sendPush(ctx.db, signer, subscription, ctx.now),
    ),
  );
}
