// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';

// jsdom ships `crypto.getRandomValues` but not `crypto.subtle`, which HKDF in
// the shared crypto module needs. Install Node's WebCrypto for tests only.
if (globalThis.crypto?.subtle === undefined) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
}

afterEach(() => {
  cleanup();
});
