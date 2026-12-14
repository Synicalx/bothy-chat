// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  BLOB_VERSION,
  HYBRID_PRIVATE_KEY_BYTES,
  HYBRID_PUBLIC_KEY_BYTES,
  SEAL_BYTES,
  SEAL_SUITE_XWING_V1,
  SEAL_VERSION,
  WRAPPED_PRIVATE_KEY_BYTES,
  base64ToBytes,
  bytesToBase64,
  deriveKeysFromPassword,
  encodeBase32,
  generateHybridKeyBundle,
  generateTotpSecret,
  openSealedServerKey,
  randomBytes,
  sealServerKey,
  unwrapPrivateKey,
  wrapPrivateKey,
} from '@bothy/shared/crypto';

/**
 * Account key material from the Crypto Spec. This module is a thin, audited
 * wrapper over `@bothy/shared/crypto`; it must never grow a second primitive.
 *
 * Secret values (password, wrapping key, private bundle, server keys) are
 * returned to the caller in memory only. Errors carry a machine code and never
 * include an input value.
 */

export const ACCOUNT_SALT_BYTES = 16;
export const AUTH_KEY_BYTES = 32;
export const SERVER_KEY_BYTES = 32;

export type KeyMaterialErrorCode = 'bad_input' | 'bad_blob' | 'decrypt_failed';

const ERROR_MESSAGES: Record<KeyMaterialErrorCode, string> = {
  bad_input: 'Invalid key material input',
  bad_blob: 'Invalid key material blob',
  decrypt_failed: 'Key material could not be decrypted',
};

export class KeyMaterialError extends Error {
  readonly code: KeyMaterialErrorCode;

  constructor(code: KeyMaterialErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'KeyMaterialError';
    this.code = code;
  }
}

export interface AccountMaterialResult {
  /** base64, 16 bytes. */
  readonly salt: string;
  /** base64, 32 bytes. The only derived value ever sent to the server. */
  readonly authKey: string;
  /** base64, 1216 byte Bothy-order xwing-v1 public bundle. */
  readonly publicKey: string;
  /** base64, 2473 byte `0x01` blob wrapping the private bundle. */
  readonly encPrivateKey: string;
  /** base32 TOTP secret for the authenticator. */
  readonly totpSecret: string;
  /** In-memory only. Never persisted. */
  readonly privateKeyBundle: Uint8Array;
  /** In-memory only. Never persisted. */
  readonly wrappingKey: Uint8Array;
}

function decodeFixedBase64(
  value: string,
  length: number,
  code: KeyMaterialErrorCode,
): Uint8Array {
  const bytes = base64ToBytes(value);
  if (bytes === null || bytes.length !== length) {
    throw new KeyMaterialError(code);
  }
  return bytes;
}

function requireSealIds(keyVersion: number, accountId: number): void {
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new KeyMaterialError('bad_input');
  }
  if (!Number.isSafeInteger(accountId) || accountId < 1) {
    throw new KeyMaterialError('bad_input');
  }
}

/**
 * Generates everything setup, join, and reset need: a fresh salt, the derived
 * auth and wrapping keys, a fresh hybrid bundle, its wrapped private key, and a
 * TOTP secret. The caller keeps the private bundle and wrapping key in memory.
 */
export async function createAccountMaterial(
  password: string,
): Promise<AccountMaterialResult> {
  const salt = randomBytes(ACCOUNT_SALT_BYTES);
  const { authKey, wrappingKey } = await deriveKeysFromPassword(password, salt);
  const bundle = await generateHybridKeyBundle();
  const encPrivateKey = await wrapPrivateKey(wrappingKey, bundle.privateKey);

  return {
    salt: bytesToBase64(salt),
    authKey: bytesToBase64(authKey),
    publicKey: bytesToBase64(bundle.publicKey),
    encPrivateKey: bytesToBase64(encPrivateKey),
    totpSecret: encodeBase32(generateTotpSecret()),
    privateKeyBundle: bundle.privateKey,
    wrappingKey,
  };
}

/** Re-derives the login auth key and the local wrapping key from the salt. */
export async function deriveLoginMaterial(
  password: string,
  saltBase64: string,
): Promise<{ authKey: string; wrappingKey: Uint8Array }> {
  const salt = decodeFixedBase64(saltBase64, ACCOUNT_SALT_BYTES, 'bad_input');
  const { authKey, wrappingKey } = await deriveKeysFromPassword(password, salt);
  return { authKey: bytesToBase64(authKey), wrappingKey };
}

/** Unwraps the private bundle with the in-memory wrapping key. */
export async function openPrivateKeyBundle(
  wrappingKey: Uint8Array,
  encPrivateKeyBase64: string,
): Promise<Uint8Array> {
  if (wrappingKey.length !== AUTH_KEY_BYTES) {
    throw new KeyMaterialError('bad_input');
  }

  const encPrivateKey = decodeFixedBase64(
    encPrivateKeyBase64,
    WRAPPED_PRIVATE_KEY_BYTES,
    'bad_blob',
  );
  if (encPrivateKey[0] !== BLOB_VERSION) {
    throw new KeyMaterialError('bad_blob');
  }

  try {
    return await unwrapPrivateKey(wrappingKey, encPrivateKey);
  } catch {
    throw new KeyMaterialError('decrypt_failed');
  }
}

export function generateServerKey(): Uint8Array {
  return randomBytes(SERVER_KEY_BYTES);
}

/** Seals a server key to an account's public bundle for one version. */
export async function sealForAccount(input: {
  serverKey: Uint8Array;
  publicKeyBase64: string;
  keyVersion: number;
  accountId: number;
}): Promise<string> {
  if (input.serverKey.length !== SERVER_KEY_BYTES) {
    throw new KeyMaterialError('bad_input');
  }
  requireSealIds(input.keyVersion, input.accountId);

  const publicKeyBundle = decodeFixedBase64(
    input.publicKeyBase64,
    HYBRID_PUBLIC_KEY_BYTES,
    'bad_input',
  );

  const sealed = await sealServerKey({
    serverKey: input.serverKey,
    publicKeyBundle,
    keyVersion: input.keyVersion,
    accountId: input.accountId,
  });
  return bytesToBase64(sealed);
}

/** Opens a version-bound seal with the in-memory private bundle. */
export async function openServerKey(input: {
  sealedKeyBase64: string;
  privateKeyBundle: Uint8Array;
  keyVersion: number;
  accountId: number;
}): Promise<Uint8Array> {
  if (input.privateKeyBundle.length !== HYBRID_PRIVATE_KEY_BYTES) {
    throw new KeyMaterialError('bad_input');
  }
  requireSealIds(input.keyVersion, input.accountId);

  const sealedKey = decodeFixedBase64(input.sealedKeyBase64, SEAL_BYTES, 'bad_blob');
  if (
    sealedKey[0] !== SEAL_VERSION ||
    sealedKey[1] !== SEAL_SUITE_XWING_V1
  ) {
    throw new KeyMaterialError('bad_blob');
  }

  try {
    return await openSealedServerKey({
      sealedKey,
      privateKeyBundle: input.privateKeyBundle,
      keyVersion: input.keyVersion,
      accountId: input.accountId,
    });
  } catch {
    throw new KeyMaterialError('decrypt_failed');
  }
}
