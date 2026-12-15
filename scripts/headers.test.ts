// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const headers = readFileSync(
  new URL('../apps/web/public/_headers', import.meta.url),
  'utf8',
);

test('Pages CSP allows WebAssembly for the client crypto but not full eval', () => {
  const csp = /Content-Security-Policy:\s*(.+)/i.exec(headers)?.[1];
  assert.ok(csp, 'missing Content-Security-Policy');
  assert.match(csp, /script-src[^;]*'wasm-unsafe-eval'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-eval'/);
});

test('Pages allows the client-direct KLIPY hosts and denies framing', () => {
  const csp = /Content-Security-Policy:\s*(.+)/i.exec(headers)?.[1];
  assert.ok(csp, 'missing Content-Security-Policy');
  assert.match(csp, /connect-src[^;]*https:\/\/api\.klipy\.com/);
  assert.match(csp, /img-src[^;]*https:\/\/static\.klipy\.com/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('Pages isolates the document and its resources', () => {
  assert.match(headers, /^\s*Cross-Origin-Opener-Policy: same-origin$/m);
  assert.match(headers, /^\s*Cross-Origin-Resource-Policy: same-origin$/m);
});
