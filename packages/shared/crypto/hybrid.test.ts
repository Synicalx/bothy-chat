// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import { randomBytes } from './encoding';
import {
  HYBRID_PRIVATE_KEY_BYTES,
  HYBRID_PUBLIC_KEY_BYTES,
  WRAPPED_PRIVATE_KEY_BYTES,
  generateHybridKeyBundle,
  hybridKeyBundleFromSeed,
  unwrapPrivateKey,
  wrapPrivateKey,
  xwingDecapsulate,
  xwingEncapsulate,
  xwingEncapsulateDerand,
} from './hybrid';
import vector from './test-vectors/xwing-vector-1.json';

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let output = '';
  for (const byte of bytes) {
    output += byte.toString(16).padStart(2, '0');
  }
  return output;
}

/** Official order is pkM || pkX and ctM || ctX; Bothy stores X first. */
function toOfficialPublicKey(bothy: Uint8Array): Uint8Array {
  const output = new Uint8Array(bothy.length);
  output.set(bothy.subarray(32), 0);
  output.set(bothy.subarray(0, 32), bothy.length - 32);
  return output;
}

function toOfficialCiphertext(bothy: Uint8Array): Uint8Array {
  const output = new Uint8Array(bothy.length);
  output.set(bothy.subarray(32), 0);
  output.set(bothy.subarray(0, 32), bothy.length - 32);
  return output;
}

describe('hybrid key bundle', () => {
  it('has the documented Bothy order and lengths', async () => {
    const bundle = await generateHybridKeyBundle();
    expect(bundle.publicKey.length).toBe(HYBRID_PUBLIC_KEY_BYTES);
    expect(bundle.privateKey.length).toBe(HYBRID_PRIVATE_KEY_BYTES);
  });

  it('is deterministic for a 32-byte seed', async () => {
    const seed = randomBytes(32);
    const first = await hybridKeyBundleFromSeed(seed);
    const second = await hybridKeyBundleFromSeed(seed);

    expect(first.publicKey).toEqual(second.publicKey);
    expect(first.privateKey).toEqual(second.privateKey);
  });

  it('rejects a seed of the wrong length', async () => {
    await expect(hybridKeyBundleFromSeed(randomBytes(31))).rejects.toMatchObject({
      code: 'invalid_length',
    });
  });
});

describe('X-Wing official test vector', () => {
  /**
   * draft-connolly-cfrg-xwing-kem-08, Appendix C (vector 1). The file stores
   * official order (pkM || pkX, ctM || ctX); the module stores X first.
   */
  it('reproduces key generation, encapsulation, and decapsulation', async () => {
    const seed = hexToBytes(vector.seed);
    const eseed = hexToBytes(vector.eseed);

    const bundle = await hybridKeyBundleFromSeed(seed);
    expect(bytesToHex(toOfficialPublicKey(bundle.publicKey))).toBe(vector.pk);

    const encapsulated = await xwingEncapsulateDerand(bundle.publicKey, eseed);
    expect(bytesToHex(encapsulated.sharedSecret)).toBe(vector.ss);
    expect(bytesToHex(toOfficialCiphertext(encapsulated.ciphertext))).toBe(vector.ct);

    const decapsulated = await xwingDecapsulate(
      bundle.privateKey,
      encapsulated.ciphertext,
    );
    expect(bytesToHex(decapsulated)).toBe(vector.ss);
  });
});

describe('X-Wing encapsulation', () => {
  it('round trips a random encapsulation in Bothy order', async () => {
    const bundle = await generateHybridKeyBundle();
    const { sharedSecret, ciphertext } = await xwingEncapsulate(bundle.publicKey);

    expect(sharedSecret.length).toBe(32);
    expect(ciphertext.length).toBe(1120);

    const recovered = await xwingDecapsulate(bundle.privateKey, ciphertext);
    expect(recovered).toEqual(sharedSecret);
  });

  it('rejects classical-only public keys', async () => {
    await expect(xwingEncapsulate(randomBytes(32))).rejects.toMatchObject({
      code: 'invalid_length',
    });
  });

  it('rejects a wrong-size private bundle or ciphertext', async () => {
    const bundle = await generateHybridKeyBundle();
    const { ciphertext } = await xwingEncapsulate(bundle.publicKey);

    await expect(
      xwingDecapsulate(bundle.privateKey.subarray(0, 32), ciphertext),
    ).rejects.toMatchObject({ code: 'invalid_length' });
    await expect(
      xwingDecapsulate(bundle.privateKey, ciphertext.subarray(0, 1119)),
    ).rejects.toMatchObject({ code: 'invalid_length' });
  });
});

describe('wrapped private key', () => {
  it('wraps to exactly 2473 bytes and unwraps with the same key', async () => {
    const bundle = await generateHybridKeyBundle();
    const wrappingKey = randomBytes(32);

    const wrapped = await wrapPrivateKey(wrappingKey, bundle.privateKey);
    expect(wrapped.length).toBe(WRAPPED_PRIVATE_KEY_BYTES);

    const unwrapped = await unwrapPrivateKey(wrappingKey, wrapped);
    expect(unwrapped).toEqual(bundle.privateKey);
  });

  it('fails with the wrong wrapping key and on tampering', async () => {
    const bundle = await generateHybridKeyBundle();
    const wrapped = await wrapPrivateKey(randomBytes(32), bundle.privateKey);

    await expect(unwrapPrivateKey(randomBytes(32), wrapped)).rejects.toMatchObject({
      code: 'decrypt_failed',
    });

    const tampered = new Uint8Array(wrapped);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x01;
    await expect(unwrapPrivateKey(randomBytes(32), tampered)).rejects.toMatchObject({
      code: 'decrypt_failed',
    });
  });

  it('rejects a private bundle of the wrong length before wrapping', async () => {
    await expect(
      wrapPrivateKey(randomBytes(32), randomBytes(32)),
    ).rejects.toMatchObject({ code: 'invalid_length' });
  });
});
