// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  ARGON2_ITERATIONS,
  ARGON2_MEMORY_KIB,
  ARGON2_PARALLELISM,
} from '../config';
import { argon2id } from 'hash-wasm';

import { CryptoError, utf8 } from './encoding';

/**
 * Password stretching and key separation from the Crypto Spec:
 *
 *   password + salt --Argon2id--> master (32)
 *   master --HKDF-SHA256--> authKey     (info "bothy/v1/auth")
 *   master --HKDF-SHA256--> wrappingKey (info "bothy/v1/wrap")
 *
 * `master` and `wrappingKey` are never persisted. Only `authKey` is ever sent
 * to the server, and only over TLS.
 */

const SALT_BYTES = 16;
const MASTER_BYTES = 32;
const AUTH_INFO = 'bothy/v1/auth';
const WRAP_INFO = 'bothy/v1/wrap';

export interface DerivedKeys {
  readonly authKey: Uint8Array;
  readonly wrappingKey: Uint8Array;
}

export async function deriveMaster(password: string, salt: Uint8Array): Promise<Uint8Array> {
  if (salt.length !== SALT_BYTES) {
    throw new CryptoError('invalid_length', 'Password salt must be 16 bytes');
  }

  const master = await argon2id({
    password: utf8(password),
    salt,
    iterations: ARGON2_ITERATIONS,
    parallelism: ARGON2_PARALLELISM,
    memorySize: ARGON2_MEMORY_KIB,
    hashLength: MASTER_BYTES,
    outputType: 'binary',
  });

  if (master.length !== MASTER_BYTES) {
    throw new CryptoError('invalid_length', 'Argon2id returned an unexpected length');
  }
  return master;
}

async function hkdfSha256(ikm: Uint8Array, info: string): Promise<Uint8Array> {
  // Copy into ArrayBuffer-backed arrays so WebCrypto's BufferSource type
  // accepts them under strict typed-array generics.
  const keyData = new Uint8Array(ikm);
  const baseKey = await crypto.subtle.importKey('raw', keyData, 'HKDF', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      // The Crypto Spec fixes the info strings only. HKDF salt is the
      // default empty salt.
      salt: new Uint8Array(0),
      info: new Uint8Array(utf8(info)),
    },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

export async function deriveKeysFromPassword(
  password: string,
  salt: Uint8Array,
): Promise<DerivedKeys> {
  const master = await deriveMaster(password, salt);
  const [authKey, wrappingKey] = await Promise.all([
    hkdfSha256(master, AUTH_INFO),
    hkdfSha256(master, WRAP_INFO),
  ]);
  return { authKey, wrappingKey };
}
