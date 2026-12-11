import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Tests run in the Workers runtime. They load the committed example config,
 * never the git-ignored `wrangler.toml`, and supply fixed non-secret test
 * values so local `.dev.vars`/`.env` files cannot change the outcome.
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: './src/index.ts',
      remoteBindings: false,
      wrangler: { configPath: '../../wrangler.example.toml' },
      miniflare: {
        bindings: {
          SERVER_NAME: 'Chat',
          INSTANCE_SLUG: 'bothy',
          ALLOW_SELF_PASSWORD_CHANGE: 'false',
          ALLOWED_ORIGIN: 'https://chat.example.com',
          SETUP_TOKEN: 'test-only-not-a-real-setup-token',
          TOTP_ENC_KEY: 'test-only-not-a-real-totp-enc-key',
        },
      },
    }),
  ],
  test: {
    include: ['test/**/*.test.ts'],
  },
});
