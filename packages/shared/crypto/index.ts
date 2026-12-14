// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
export {
  BLOB_VERSION,
  NONCE_BYTES,
  TAG_BYTES,
  decryptBlob,
  encryptBlob,
} from './blob';
export {
  CryptoError,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  constantTimeEqualBytes,
  randomBytes,
  utf8,
} from './encoding';
export type { CryptoErrorCode } from './encoding';
export {
  HYBRID_PRIVATE_KEY_BYTES,
  HYBRID_PUBLIC_KEY_BYTES,
  SEAL_BYTES,
  SEAL_SUITE_XWING_V1,
  SEAL_VERSION,
  WRAPPED_PRIVATE_KEY_BYTES,
  XWING_CIPHERTEXT_BYTES,
  generateHybridKeyBundle,
  hybridKeyBundleFromSeed,
  openSealedServerKey,
  sealServerKey,
  unwrapPrivateKey,
  wrapPrivateKey,
  xwingDecapsulate,
  xwingEncapsulate,
  xwingEncapsulateDerand,
} from './hybrid';
export type {
  HybridKeyBundle,
  OpenSealInput,
  SealInput,
  XWingEncapsulation,
} from './hybrid';
export { deriveKeysFromPassword, deriveMaster } from './password';
export type { DerivedKeys } from './password';
export {
  buildOtpauthUri,
  decodeBase32,
  encodeBase32,
  generateTotpSecret,
} from './totp-secret';
