import { readFile } from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const seedPreviewFile = path.resolve(import.meta.dirname, '.seed-preview.json');

/**
 * Serve the generated M1 seed preview in the Vite dev server only.
 *
 * The file lives at apps/web/.seed-preview.json, outside public/, so Vite
 * cannot copy it into dist. The plugin is apply: 'serve', and configureServer
 * is never called during a production build.
 */
function seedPreviewPlugin(): Plugin {
  return {
    name: 'bothy-seed-preview',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/seed-preview.json', (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.end();
          return;
        }

        readFile(seedPreviewFile)
          .then((body) => {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.end(req.method === 'HEAD' ? undefined : body);
          })
          .catch(() => {
            // No seed yet: answer 404 so the client renders nothing.
            res.statusCode = 404;
            res.setHeader('Cache-Control', 'no-store');
            res.end();
          });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), seedPreviewPlugin()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
  },
});
