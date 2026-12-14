// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { PublicConfig } from '@bothy/shared';
import { GIF_PROVIDER, KEY_SUITE } from '@bothy/shared/config';
import { z } from 'zod';
import { ApiClientError, getJson } from './transport';

/**
 * Runtime validation for GET /api/config. Unknown fields are rejected so the
 * web app only renders a response it fully understands.
 */
export const publicConfigSchema = z
  .strictObject({
    serverName: z.string().min(1),
    setupRequired: z.boolean(),
    joinEnabled: z.boolean(),
    gifEnabled: z.boolean(),
    gifProvider: z.literal(GIF_PROVIDER).optional(),
    gifClientKey: z.string().min(1).optional(),
    pushEnabled: z.boolean(),
    vapidPublicKey: z.string().min(1).optional(),
    selfPasswordChangeEnabled: z.boolean(),
    keySuite: z.literal(KEY_SUITE),
  })
  .refine(
    (config) =>
      config.gifEnabled ===
      (config.gifProvider !== undefined && config.gifClientKey !== undefined),
    'gifProvider and gifClientKey must be present exactly when GIFs are enabled',
  )
  .refine(
    (config) => config.pushEnabled === (config.vapidPublicKey !== undefined),
    'vapidPublicKey must be present exactly when push is enabled',
  ) satisfies z.ZodType<PublicConfig>;

export async function fetchPublicConfig(signal?: AbortSignal): Promise<PublicConfig> {
  const payload = await getJson('/api/config', signal);
  const parsed = publicConfigSchema.safeParse(payload);

  if (!parsed.success) {
    throw new ApiClientError('invalid_response');
  }

  return parsed.data;
}
