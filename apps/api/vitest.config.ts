// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Tests run in the Workers runtime. They load the committed example config,
 * never the git-ignored `wrangler.toml`, and supply fixed non-secret test
 * values so local `.dev.vars`/`.env` files cannot change the outcome.
 *
 * The `DB` D1 binding is supplied by the test Miniflare environment, so tests
 * never touch the ignored local database or real Cloudflare resources. Tests
 * apply `migrations/0001_init.sql` themselves against the test database.
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: './src/index.ts',
      remoteBindings: false,
      wrangler: { configPath: '../../wrangler.example.toml' },
      miniflare: {
        d1Databases: {
          DB: 'bothy-test-db',
        },
        r2Buckets: {
          MEDIA: 'bothy-test-media',
        },
        bindings: {
          SERVER_NAME: 'Chat',
          INSTANCE_SLUG: 'bothy',
          ALLOW_SELF_PASSWORD_CHANGE: 'false',
          ALLOWED_ORIGIN: 'https://chat.example.com',
          SETUP_TOKEN: 'test-only-not-a-real-setup-token',
          TOTP_ENC_KEY: 'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcyE=',
        },
      },
    }),
  ],
  server: {
    fs: {
      // Tests import migrations/0001_init.sql?raw from the repository root.
      allow: ['../..'],
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
