// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { ConfigError, getConfig, type RawEnv } from './config';
import { internalError } from './http';
import { runRetention } from './retention';
import { handleRequest } from './router';

export default {
  async fetch(request: Request, env: RawEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      const config = getConfig(env);
      return await handleRequest(
        request,
        config,
        env.DB,
        env.MEDIA,
        (promise) => ctx.waitUntil(promise),
      );
    } catch (error) {
      if (error instanceof ConfigError) {
        // The message names keys only; it never contains a configured value.
        console.error(JSON.stringify({ event: 'config_error', message: error.message }));
      } else {
        console.error(
          JSON.stringify({ event: 'request_error', message: 'Unhandled request failure' }),
        );
      }
      return internalError();
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: RawEnv,
    _ctx: ExecutionContext,
  ): Promise<void> {
    try {
      // Parse once so a half-configured deployment fails loudly instead of
      // running retention against the wrong instance.
      getConfig(env);
      await runRetention(
        { DB: env.DB, MEDIA: env.MEDIA },
        new Date(controller.scheduledTime),
      );
    } catch (error) {
      // A scheduled failure must be visible without leaking configuration,
      // bodies, tokens, keys, endpoints, or media metadata.
      console.error(
        JSON.stringify({
          event: error instanceof ConfigError ? 'config_error' : 'retention_error',
        }),
      );
    }
  },
} satisfies ExportedHandler<RawEnv>;
