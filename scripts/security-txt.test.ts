// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildSecurityTxt,
  isValidSecurityContact,
  writeSecurityTxt,
} from './lib/security-txt.ts';

const ORIGIN = 'https://chat.example.com';

test('builds an RFC 9116 document with a one-year expiry', () => {
  const now = new Date('2026-12-15T00:00:00.000Z');
  const body = buildSecurityTxt({
    contact: 'https://example.com/security',
    origin: ORIGIN,
    now,
  });

  assert.match(body, /^Contact: https:\/\/example\.com\/security$/m);
  assert.match(body, /^Expires: 2027-12-15T00:00:00\.000Z$/m);
  assert.match(body, /^Canonical: https:\/\/chat\.example\.com\/\.well-known\/security\.txt$/m);
  assert.match(body, /^Preferred-Languages: en$/m);
});

test('accepts mailto and https contacts only', () => {
  assert.equal(isValidSecurityContact('mailto:security@example.com'), true);
  assert.equal(isValidSecurityContact('https://example.com/security'), true);
  assert.equal(isValidSecurityContact('http://example.com/security'), false);
  assert.equal(isValidSecurityContact('mailto:'), false);
  assert.equal(isValidSecurityContact('security@example.com'), false);
  assert.equal(isValidSecurityContact('https://example.com/\nContact: evil'), false);
});

test('rejects an injected multi-line contact', () => {
  assert.throws(
    () =>
      buildSecurityTxt({
        contact: 'https://example.com/security\nContact: https://evil.example',
        origin: ORIGIN,
      }),
    /SECURITY_CONTACT must be a mailto: or https: URL/,
  );
});

test('writes dist/.well-known/security.txt and creates the directory', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'bothy-security-txt-'));
  try {
    const dist = path.join(directory, 'dist');
    const file = writeSecurityTxt(dist, {
      contact: 'mailto:security@example.com',
      origin: ORIGIN,
      now: new Date('2026-12-15T00:00:00.000Z'),
    });

    assert.equal(file, path.join(dist, '.well-known', 'security.txt'));
    assert.match(readFileSync(file, 'utf8'), /^Contact: mailto:security@example\.com$/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
