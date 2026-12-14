// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  TOTP_DIGITS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@bothy/shared/config';
import { z } from 'zod';

import { base64ToBytes, decodeBase32 } from '../crypto';

/** A base64 value that decodes to exactly `length` bytes. */
export function isBase64Bytes(value: string, length: number): boolean {
  const bytes = base64ToBytes(value);
  return bytes !== null && bytes.length === length;
}

/** A `0x01` blob that decodes to exactly `length` bytes. */
export function isVersionedBlob(value: string, length: number): boolean {
  const bytes = base64ToBytes(value);
  return bytes !== null && bytes.length === length && bytes[0] === 0x01;
}

export const PUBLIC_KEY_BYTES = 32 + 1184;
export const ENC_PRIVATE_KEY_BYTES = 1 + 24 + 2432 + 16;

export const usernameInput = z
  .string()
  .trim()
  .min(1)
  .max(USERNAME_MAX_LENGTH * 2)
  .transform((value) => value.toLowerCase());

export const accountUsername = z
  .string()
  .trim()
  .transform((value) => value.toLowerCase())
  .pipe(
    z
      .string()
      .min(USERNAME_MIN_LENGTH)
      .max(USERNAME_MAX_LENGTH)
      .regex(/^[a-z0-9_-]+$/),
  );

export const authKeySchema = z
  .string()
  .refine((value) => isBase64Bytes(value, 32), { message: 'authKey must be 32 base64 bytes' });

export const saltSchema = z
  .string()
  .refine((value) => isBase64Bytes(value, 16), { message: 'salt must be 16 base64 bytes' });

export const publicKeySchema = z
  .string()
  .refine((value) => isBase64Bytes(value, PUBLIC_KEY_BYTES), {
    message: 'publicKey must be a 1216 byte xwing-v1 bundle',
  });

export const encPrivateKeySchema = z
  .string()
  .refine((value) => isVersionedBlob(value, ENC_PRIVATE_KEY_BYTES), {
    message: 'encPrivateKey must be a 2473 byte 0x01 blob',
  });

export const totpSecretSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((value) => {
    const decoded = decodeBase32(value);
    return decoded !== null && decoded.length > 0;
  }, { message: 'totpSecret must be base32' });

export const totpCodeSchema = z
  .string()
  .regex(new RegExp(`^\\d{${TOTP_DIGITS}}$`), {
    message: `totpCode must be ${TOTP_DIGITS} digits`,
  });

export const inviteCodeSchema = z.string().min(1).max(256);

const accountMaterial = {
  username: accountUsername,
  salt: saltSchema,
  authKey: authKeySchema,
  publicKey: publicKeySchema,
  encPrivateKey: encPrivateKeySchema,
  totpSecret: totpSecretSchema,
  totpCode: totpCodeSchema,
};

export const setupAccountBody = z.strictObject(accountMaterial);

export const registerBody = z.strictObject({
  inviteCode: inviteCodeSchema,
  ...accountMaterial,
});

export const loginPasswordBody = z.strictObject({
  username: usernameInput,
  authKey: authKeySchema,
});

export const loginTotpBody = z.strictObject({
  pendingToken: z.string().min(1).max(256),
  code: totpCodeSchema,
});

export const saltQuery = z.strictObject({
  username: usernameInput,
});

export const emptyQuery = z.strictObject({});
