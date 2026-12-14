// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  PASSWORD_MIN_LENGTH,
  TOTP_DIGITS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@bothy/shared/config';

/** Mirrors the API's username rule. Input is normalized before validation. */
export const USERNAME_PATTERN = new RegExp(
  `^[a-z0-9_-]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`,
);

export const TOTP_CODE_PATTERN = new RegExp(`^\\d{${TOTP_DIGITS}}$`);

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function usernameError(value: string): string | null {
  if (value.length === 0) {
    return 'Enter a username.';
  }
  if (!USERNAME_PATTERN.test(value)) {
    return `Use ${USERNAME_MIN_LENGTH}–${USERNAME_MAX_LENGTH} lowercase letters, digits, underscores, or dashes.`;
  }
  return null;
}

export function passwordError(value: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  return null;
}

export function confirmPasswordError(
  password: string,
  confirm: string,
): string | null {
  if (password !== confirm) {
    return 'Passwords do not match.';
  }
  return null;
}

export function totpCodeError(value: string): string | null {
  if (!TOTP_CODE_PATTERN.test(value)) {
    return `Enter the ${TOTP_DIGITS}-digit code.`;
  }
  return null;
}
