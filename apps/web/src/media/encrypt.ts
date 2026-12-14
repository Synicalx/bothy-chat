// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { decryptBlob, encryptBlob, randomBytes } from '@bothy/shared/crypto';

/**
 * Per-file media encryption. Every media blob, including each thumbnail, gets
 * its own random 32-byte key; the key travels only inside the message envelope
 * and the server never sees it.
 *
 * All framing and primitives come from the shared crypto module. This file is a
 * thin wrapper so media code never reaches for a cipher directly.
 */

/** XChaCha20-Poly1305 key length, matching the shared `0x01` blob module. */
const MEDIA_KEY_BYTES = 32;

export interface EncryptedMedia {
  readonly key: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/**
 * Encrypts one media blob. A fresh random key is generated unless the caller
 * supplies one, which exists only for tests and deterministic fixtures.
 */
export async function encryptMediaBytes(
  plaintext: Uint8Array,
  key: Uint8Array = randomBytes(MEDIA_KEY_BYTES),
): Promise<EncryptedMedia> {
  // Copy into a local typed array: the source can come from a different realm
  // (jsdom, a worker, a File read) and libsodium checks `instanceof`.
  const secret = Uint8Array.from(plaintext);
  const ciphertext = await encryptBlob(key, secret);
  return { key, ciphertext };
}

/**
 * Decrypts one media blob. Authentication failure rejects; a partial or
 * unauthenticated plaintext is never returned.
 */
export async function decryptMediaBytes(
  key: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  return decryptBlob(key, ciphertext);
}
