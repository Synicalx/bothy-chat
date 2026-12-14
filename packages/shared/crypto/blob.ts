// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import sodium from 'libsodium-wrappers';

import { CryptoError, concatBytes, randomBytes } from './encoding';

/**
 * The `0x01` symmetric blob format from the Crypto Spec:
 *
 *   byte 0      version, 0x01
 *   byte 1..24  nonce, 24 random bytes
 *   byte 25..   XChaCha20-Poly1305 ciphertext and tag
 *
 * The same framing is used for messages, media, `encPrivateKey`, and the TOTP
 * secret at rest. libsodium-wrappers is the client implementation; the Worker
 * uses the identical cipher and framing through `@noble/ciphers`.
 */

export const BLOB_VERSION = 0x01;
export const NONCE_BYTES = 24;
export const TAG_BYTES = 16;

const KEY_BYTES = 32;
const BLOB_MIN_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

function requireKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) {
    throw new CryptoError('invalid_key', 'Blob key must be 32 bytes');
  }
}

export async function encryptBlob(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  requireKey(key);
  await sodium.ready;

  const nonce = randomBytes(NONCE_BYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    aad ?? null,
    null,
    nonce,
    key,
  );

  return concatBytes(Uint8Array.of(BLOB_VERSION), nonce, ciphertext);
}

export async function decryptBlob(
  key: Uint8Array,
  blob: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  requireKey(key);

  if (blob.length < BLOB_MIN_BYTES) {
    throw new CryptoError('invalid_length', 'Blob is too short');
  }
  if ((blob[0] ?? 0) !== BLOB_VERSION) {
    throw new CryptoError('unsupported_version', 'Unsupported blob version');
  }

  await sodium.ready;

  const nonce = blob.subarray(1, 1 + NONCE_BYTES);
  const ciphertext = blob.subarray(1 + NONCE_BYTES);

  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      ciphertext,
      aad ?? null,
      nonce,
      key,
    );
  } catch {
    // Never surface partial plaintext or library detail on an authentication
    // failure. The tag check is the only accepted path.
    throw new CryptoError('decrypt_failed', 'Blob authentication failed');
  }
}
