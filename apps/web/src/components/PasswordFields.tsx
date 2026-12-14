// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { PASSWORD_MIN_LENGTH } from '@bothy/shared/config';

import { TextField } from './Form';

interface PasswordFieldsProps {
  readonly password: string;
  readonly confirmPassword: string;
  readonly onPasswordChange: (value: string) => void;
  readonly onConfirmPasswordChange: (value: string) => void;
  readonly passwordError?: string | null;
  readonly confirmError?: string | null;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
}

const PASSWORD_HINT = `At least ${PASSWORD_MIN_LENGTH} characters.`;

/** New-password and confirm fields with the shared length floor. */
export function PasswordFields({
  password,
  confirmPassword,
  onPasswordChange,
  onConfirmPasswordChange,
  passwordError,
  confirmError,
  disabled,
  autoFocus,
}: PasswordFieldsProps) {
  return (
    <>
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(event) => onPasswordChange(event.target.value)}
        hint={PASSWORD_HINT}
        error={passwordError}
        disabled={disabled}
        autoFocus={autoFocus}
        required
      />
      <TextField
        id="confirm-password"
        label="Confirm password"
        type="password"
        autoComplete="new-password"
        value={confirmPassword}
        onChange={(event) => onConfirmPasswordChange(event.target.value)}
        error={confirmError}
        disabled={disabled}
        required
      />
    </>
  );
}
