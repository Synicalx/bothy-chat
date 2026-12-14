// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

import { randomBytes } from './encoding';

/**
 * The `0x01` symmetric blob format from the Crypto Spec:
 *
 *   byte 0      version, 0x01
 *   byte 1..24  nonce, 24 random bytes
 *   byte 25..   XChaCha20-Poly1305 ciphertext and tag
 *
 * The same framing is used for messages, media, `encPrivateKey`, and the TOTP
 * secret at rest. The Worker only produces the TOTP-at-rest variant in M2; the
 * client keeps using libsodium-wrappers for the rest.
 */

export const BLOB_VERSION = 0x01;
export const BLOB_NONCE_BYTES = 24;
export const BLOB_TAG_BYTES = 16;
export const BLOB_MIN_BYTES = 1 + BLOB_NONCE_BYTES + BLOB_TAG_BYTES;

export function encryptBlob(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (key.length !== 32) {
    throw new Error('Blob key must be 32 bytes');
  }
  const nonce = randomBytes(BLOB_NONCE_BYTES);
  const ciphertext = xchacha20poly1305(key, nonce).encrypt(plaintext);
  const blob = new Uint8Array(1 + BLOB_NONCE_BYTES + ciphertext.length);
  blob[0] = BLOB_VERSION;
  blob.set(nonce, 1);
  blob.set(ciphertext, 1 + BLOB_NONCE_BYTES);
  return blob;
}

export function decryptBlob(key: Uint8Array, blob: Uint8Array): Uint8Array {
  if (key.length !== 32) {
    throw new Error('Blob key must be 32 bytes');
  }
  if (blob.length < BLOB_MIN_BYTES || blob[0] !== BLOB_VERSION) {
    throw new Error('Invalid blob framing');
  }
  const nonce = blob.subarray(1, 1 + BLOB_NONCE_BYTES);
  const ciphertext = blob.subarray(1 + BLOB_NONCE_BYTES);
  return xchacha20poly1305(key, nonce).decrypt(ciphertext);
}
