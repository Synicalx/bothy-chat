// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { sha3_256, shake256 } from '@noble/hashes/sha3.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import sodium from 'libsodium-wrappers';

import {
  BLOB_VERSION,
  NONCE_BYTES,
  decryptBlob,
  encryptBlob,
} from './blob';
import { CryptoError, concatBytes, randomBytes, utf8 } from './encoding';

/**
 * Hybrid account keys (X25519 + ML-KEM-768) and the `0x02` X-Wing seal.
 *
 * Bothy key order, deliberately different from the official X-Wing test-vector
 * order because the API stores the X25519 key first:
 *
 *   publicKeyBundle  = x25519 public (32) || mlkem encapsulation key (1184)
 *   privateKeyBundle = x25519 private (32) || mlkem decapsulation key (2400)
 *
 * The official X-Wing construction is used unchanged. Only the serialization
 * order differs. Combiner and encapsulation follow
 * draft-connolly-cfrg-xwing-kem-08, Appendix B.
 */

export const SEAL_VERSION = 0x02;
export const SEAL_SUITE_XWING_V1 = 0x01;

export const HYBRID_PUBLIC_KEY_BYTES = 32 + 1184; // 1216
export const HYBRID_PRIVATE_KEY_BYTES = 32 + 2400; // 2432
export const WRAPPED_PRIVATE_KEY_BYTES = 1 + 24 + 2432 + 16; // 2473
export const XWING_CIPHERTEXT_BYTES = 32 + 1088; // 1120
export const SEAL_BYTES = 2 + XWING_CIPHERTEXT_BYTES + 24 + 48; // 1194

const X25519_BYTES = 32;
const SERVER_KEY_BYTES = 32;
const WRAPPED_KEY_BYTES = 2432;
const ESLABEL =
  // XWingLabel is the six ASCII bytes "\./" followed by "/^\".
  Uint8Array.of(0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c);
const SEAL_AAD_LABEL = 'bothy/v1/seal';

export interface HybridKeyBundle {
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
}

function requireLength(
  value: Uint8Array,
  expected: number,
  label: string,
  code: 'invalid_length' | 'invalid_input' = 'invalid_length',
): void {
  if (value.length !== expected) {
    throw new CryptoError(code, `${label} must be ${expected} bytes`);
  }
}

function xwingCombiner(
  ssM: Uint8Array,
  ssX: Uint8Array,
  ctX: Uint8Array,
  pkX: Uint8Array,
): Uint8Array {
  return sha3_256(concatBytes(ssM, ssX, ctX, pkX, ESLABEL));
}

function scalarMultBase(scalar: Uint8Array): Uint8Array {
  try {
    return sodium.crypto_scalarmult_base(scalar);
  } catch {
    throw new CryptoError('invalid_key', 'Invalid X25519 scalar');
  }
}

function scalarMult(scalar: Uint8Array, point: Uint8Array): Uint8Array {
  try {
    return sodium.crypto_scalarmult(scalar, point);
  } catch {
    throw new CryptoError('invalid_key', 'Invalid X25519 input');
  }
}

export async function hybridKeyBundleFromSeed(seed: Uint8Array): Promise<HybridKeyBundle> {
  requireLength(seed, 32, 'X-Wing seed');

  await sodium.ready;

  const expanded = shake256(seed, { dkLen: 96 });
  const { publicKey: pkM, secretKey: skM } = ml_kem768.keygen(expanded.slice(0, 64));
  const skX = expanded.slice(64, 96);
  const pkX = scalarMultBase(skX);

  return {
    publicKey: concatBytes(pkX, pkM),
    privateKey: concatBytes(skX, skM),
  };
}

export async function generateHybridKeyBundle(): Promise<HybridKeyBundle> {
  return hybridKeyBundleFromSeed(randomBytes(32));
}

export async function wrapPrivateKey(
  wrappingKey: Uint8Array,
  privateKeyBundle: Uint8Array,
): Promise<Uint8Array> {
  requireLength(privateKeyBundle, WRAPPED_KEY_BYTES, 'Private key bundle');
  const wrapped = await encryptBlob(wrappingKey, privateKeyBundle);
  if (wrapped.length !== WRAPPED_PRIVATE_KEY_BYTES) {
    throw new CryptoError('invalid_length', 'Wrapped private key has an unexpected length');
  }
  return wrapped;
}

export async function unwrapPrivateKey(
  wrappingKey: Uint8Array,
  encPrivateKey: Uint8Array,
): Promise<Uint8Array> {
  const privateKeyBundle = await decryptBlob(wrappingKey, encPrivateKey);
  if (privateKeyBundle.length !== WRAPPED_KEY_BYTES) {
    throw new CryptoError('invalid_length', 'Private key bundle has an unexpected length');
  }
  return privateKeyBundle;
}

export interface XWingEncapsulation {
  readonly sharedSecret: Uint8Array;
  readonly ciphertext: Uint8Array;
}

function encapsulateWithEseed(
  pkX: Uint8Array,
  pkM: Uint8Array,
  eseed: Uint8Array,
): XWingEncapsulation {
  const esk = eseed.slice(32, 64);
  const mlkemMessage = eseed.slice(0, 32);

  const ctX = scalarMultBase(esk);
  const ssX = scalarMult(esk, pkX);
  const { sharedSecret: ssM, cipherText: ctM } = ml_kem768.encapsulate(
    pkM,
    mlkemMessage,
  );
  const sharedSecret = xwingCombiner(ssM, ssX, ctX, pkX);

  // Bothy ciphertext order: X25519 ephemeral public key first, then ML-KEM.
  return { sharedSecret, ciphertext: concatBytes(ctX, ctM) };
}

export async function xwingEncapsulate(
  publicKeyBundle: Uint8Array,
): Promise<XWingEncapsulation> {
  requireLength(publicKeyBundle, HYBRID_PUBLIC_KEY_BYTES, 'Hybrid public key bundle');
  await sodium.ready;

  return encapsulateWithEseed(
    publicKeyBundle.slice(0, X25519_BYTES),
    publicKeyBundle.slice(X25519_BYTES),
    randomBytes(64),
  );
}

export async function xwingEncapsulateDerand(
  publicKeyBundle: Uint8Array,
  eseed: Uint8Array,
): Promise<XWingEncapsulation> {
  requireLength(publicKeyBundle, HYBRID_PUBLIC_KEY_BYTES, 'Hybrid public key bundle');
  requireLength(eseed, 64, 'X-Wing encapsulation seed');
  await sodium.ready;

  return encapsulateWithEseed(
    publicKeyBundle.slice(0, X25519_BYTES),
    publicKeyBundle.slice(X25519_BYTES),
    eseed,
  );
}

export async function xwingDecapsulate(
  privateKeyBundle: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  requireLength(privateKeyBundle, HYBRID_PRIVATE_KEY_BYTES, 'Hybrid private key bundle');
  requireLength(ciphertext, XWING_CIPHERTEXT_BYTES, 'X-Wing ciphertext');
  await sodium.ready;

  const skX = privateKeyBundle.slice(0, X25519_BYTES);
  const skM = privateKeyBundle.slice(X25519_BYTES);
  const ctX = ciphertext.slice(0, X25519_BYTES);
  const ctM = ciphertext.slice(X25519_BYTES);

  const ssM = ml_kem768.decapsulate(ctM, skM);
  const ssX = scalarMult(skX, ctX);
  const pkX = scalarMultBase(skX);

  return xwingCombiner(ssM, ssX, ctX, pkX);
}

/**
 * `uint32BE` local helper. The seal AAD is exactly
 * `utf8("bothy/v1/seal") || uint32BE(keyVersion) || uint32BE(accountId)`,
 * binding a seal to its key version and account so it cannot be relabelled.
 */
function uint32Be(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new CryptoError('invalid_input', 'Seal AAD value is not a uint32');
  }
  return Uint8Array.of(
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
}

function sealAad(keyVersion: number, accountId: number): Uint8Array {
  return concatBytes(utf8(SEAL_AAD_LABEL), uint32Be(keyVersion), uint32Be(accountId));
}

export interface SealInput {
  readonly serverKey: Uint8Array;
  readonly publicKeyBundle: Uint8Array;
  readonly keyVersion: number;
  readonly accountId: number;
}

export interface OpenSealInput {
  readonly sealedKey: Uint8Array;
  readonly privateKeyBundle: Uint8Array;
  readonly keyVersion: number;
  readonly accountId: number;
}

export async function sealServerKey(input: SealInput): Promise<Uint8Array> {
  if (input.serverKey.length !== SERVER_KEY_BYTES) {
    throw new CryptoError('invalid_input', 'Server key must be 32 bytes');
  }
  if (input.publicKeyBundle.length !== HYBRID_PUBLIC_KEY_BYTES) {
    throw new CryptoError('invalid_input', 'Hybrid public key bundle must be 1216 bytes');
  }

  const { sharedSecret, ciphertext } = await xwingEncapsulate(input.publicKeyBundle);
  const aad = sealAad(input.keyVersion, input.accountId);

  // Reuse the shared 0x01 framing for the AEAD portion, then splice it into
  // the 0x02 seal layout: header || ctX || ctM || nonce || ciphertext+tag.
  const encrypted = await encryptBlob(sharedSecret, input.serverKey, aad);
  const nonce = encrypted.subarray(1, 1 + NONCE_BYTES);
  const encryptedKey = encrypted.subarray(1 + NONCE_BYTES);

  const sealed = concatBytes(
    Uint8Array.of(SEAL_VERSION, SEAL_SUITE_XWING_V1),
    ciphertext,
    nonce,
    encryptedKey,
  );
  if (sealed.length !== SEAL_BYTES) {
    throw new CryptoError('invalid_length', 'Sealed key has an unexpected length');
  }
  return sealed;
}

export async function openSealedServerKey(input: OpenSealInput): Promise<Uint8Array> {
  if (input.sealedKey.length !== SEAL_BYTES) {
    throw new CryptoError('invalid_length', 'Sealed key must be 1194 bytes');
  }
  if ((input.sealedKey[0] ?? -1) !== SEAL_VERSION) {
    throw new CryptoError('invalid_blob', 'Unsupported seal version');
  }
  if ((input.sealedKey[1] ?? -1) !== SEAL_SUITE_XWING_V1) {
    throw new CryptoError('unsupported_suite', 'Unsupported seal suite');
  }
  requireLength(input.privateKeyBundle, HYBRID_PRIVATE_KEY_BYTES, 'Hybrid private key bundle');

  const ciphertext = input.sealedKey.subarray(2, 2 + XWING_CIPHERTEXT_BYTES);
  const nonce = input.sealedKey.subarray(
    2 + XWING_CIPHERTEXT_BYTES,
    2 + XWING_CIPHERTEXT_BYTES + NONCE_BYTES,
  );
  const encryptedKey = input.sealedKey.subarray(2 + XWING_CIPHERTEXT_BYTES + NONCE_BYTES);

  const sharedSecret = await xwingDecapsulate(input.privateKeyBundle, ciphertext);
  const aad = sealAad(input.keyVersion, input.accountId);
  const blob = concatBytes(Uint8Array.of(BLOB_VERSION), nonce, encryptedKey);
  const serverKey = await decryptBlob(sharedSecret, blob, aad);

  if (serverKey.length !== SERVER_KEY_BYTES) {
    throw new CryptoError('invalid_length', 'Opened server key has an unexpected length');
  }
  return serverKey;
}
