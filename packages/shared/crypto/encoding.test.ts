// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import {
  CryptoError,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  constantTimeEqualBytes,
  randomBytes,
  utf8,
} from './encoding';

describe('encoding helpers', () => {
  it('round trips bytes through base64', () => {
    const bytes = randomBytes(32);
    const encoded = bytesToBase64(bytes);
    const decoded = base64ToBytes(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded).toEqual(bytes);
  });

  it('matches standard base64 and rejects malformed input', () => {
    expect(bytesToBase64(utf8('hello'))).toBe('aGVsbG8=');
    expect(base64ToBytes('aGVsbG8=')).toEqual(utf8('hello'));
    expect(base64ToBytes('')).toBeNull();
    expect(base64ToBytes('not-base64')).toBeNull();
    expect(base64ToBytes('aGVsbG8')).toBeNull();
    expect(base64ToBytes('aGVsbG8===')).toBeNull();
  });

  it('encodes UTF-8', () => {
    expect(Array.from(utf8('é'))).toEqual([0xc3, 0xa9]);
  });

  it('concatenates byte arrays', () => {
    expect(concatBytes(Uint8Array.of(1, 2), Uint8Array.of(3), new Uint8Array(0))).toEqual(
      Uint8Array.of(1, 2, 3),
    );
    expect(concatBytes().length).toBe(0);
  });

  it('compares bytes in constant time', () => {
    expect(constantTimeEqualBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2))).toBe(true);
    expect(constantTimeEqualBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 3))).toBe(false);
    expect(constantTimeEqualBytes(Uint8Array.of(1), Uint8Array.of(1, 2))).toBe(false);
  });

  it('generates random bytes of the requested length', () => {
    const first = randomBytes(32);
    const second = randomBytes(32);
    expect(first.length).toBe(32);
    expect(second.length).toBe(32);
    expect(first).not.toEqual(second);
    expect(() => randomBytes(-1)).toThrow(CryptoError);
  });

  it('carries a CryptoError code', () => {
    const error = new CryptoError('invalid_input', 'bad');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('CryptoError');
    expect(error.code).toBe('invalid_input');
    expect(error.message).toBe('bad');
  });
});
