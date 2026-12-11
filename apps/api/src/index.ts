import { ConfigError, getConfig, type RawEnv } from './config';
import { internalError } from './http';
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
} satisfies ExportedHandler<RawEnv>;
