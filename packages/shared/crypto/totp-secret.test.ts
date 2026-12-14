// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import { randomBytes } from './encoding';
import {
  buildOtpauthUri,
  decodeBase32,
  encodeBase32,
  generateTotpSecret,
} from './totp-secret';

describe('base32', () => {
  it('encodes RFC 4648 without padding', () => {
    expect(encodeBase32(new Uint8Array(0))).toBe('');
    expect(encodeBase32(Uint8Array.of(0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72))).toBe(
      'MZXW6YTBOI',
    );
  });

  it('decodes upper case, lower case, and optional padding', () => {
    const expected = Uint8Array.of(0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72);
    expect(decodeBase32('MZXW6YTBOI======')).toEqual(expected);
    expect(decodeBase32('mzxw6ytboi')).toEqual(expected);
  });

  it('round trips random bytes', () => {
    const bytes = randomBytes(20);
    expect(decodeBase32(encodeBase32(bytes))).toEqual(bytes);
  });

  it('returns null for invalid input', () => {
    expect(decodeBase32('')).toBeNull();
    expect(decodeBase32('========')).toBeNull();
    expect(decodeBase32('MZXW6YTB0I')).toBeNull();
    expect(decodeBase32('MZXW6YTB I')).toBeNull();
  });
});

describe('TOTP secrets', () => {
  it('generates 20 random bytes', () => {
    const first = generateTotpSecret();
    const second = generateTotpSecret();
    expect(first.length).toBe(20);
    expect(second.length).toBe(20);
    expect(first).not.toEqual(second);
  });

  it('builds the documented otpauth URI', () => {
    const secret = encodeBase32(randomBytes(20));
    expect(buildOtpauthUri({ issuer: 'Bothy', account: 'alice', secret })).toBe(
      `otpauth://totp/Bothy:alice?secret=${secret}` +
        '&issuer=Bothy&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('supports custom digits and period and escapes the label', () => {
    const secret = encodeBase32(randomBytes(20));
    const uri = buildOtpauthUri({
      issuer: 'My Chat',
      account: 'alice smith',
      secret,
      digits: 8,
      period: 60,
    });
    expect(uri).toBe(
      `otpauth://totp/My%20Chat:alice%20smith?secret=${secret}` +
        '&issuer=My%20Chat&algorithm=SHA1&digits=8&period=60',
    );
  });

  it('canonicalises a lowercase padded secret', () => {
    const secret = encodeBase32(randomBytes(20)).toLowerCase();
    const uri = buildOtpauthUri({ issuer: 'Bothy', account: 'alice', secret });
    expect(uri).toContain(`secret=${secret.toUpperCase()}`);
  });

  it('rejects an invalid secret', () => {
    expect(() =>
      buildOtpauthUri({ issuer: 'Bothy', account: 'alice', secret: 'not-base32!' }),
    ).toThrow();
  });
});
