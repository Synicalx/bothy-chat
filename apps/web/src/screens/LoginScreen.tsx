// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { TOTP_DIGITS } from '@bothy/shared/config';

import {
  getKeys,
  getSalt,
  postLoginPassword,
  postLoginTotp,
} from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AuthCard } from '../components/AuthCard';
import { FormError, FormNotice, TextField } from '../components/Form';
import { deriveLoginMaterial } from '../keys/material';
import { useApp } from '../state/app';
import {
  normalizeUsername,
  totpCodeError,
  usernameError,
} from './validation';

type Step = 'password' | 'totp';
type Phase = 'idle' | 'deriving' | 'submitting';

interface FieldErrors {
  readonly username?: string;
  readonly password?: string;
  readonly code?: string;
}

function loginErrorMessage(error: unknown, step: Step): string {
  if (error instanceof ApiClientError) {
    if (error.code === 'invalid_credentials') {
      return step === 'password'
        ? 'Username or password is incorrect.'
        : 'Code is incorrect.';
    }
    if (error.code === 'pending_expired') {
      return 'Login expired. Try again.';
    }
    if (error.code === 'rate_limited') {
      return 'Too many attempts. Try again shortly.';
    }
    if (error.kind === 'network') {
      return "We couldn't reach the server. Try again.";
    }
  }
  return 'Unable to sign in. Try again.';
}

export function LoginScreen() {
  const { config, flash, completeLogin } = useApp();
  const [step, setStep] = useState<Step>('password');
  const [phase, setPhase] = useState<Phase>('idle');

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pendingToken, setPendingToken] = useState<string | null>(null);

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  // The wrapping key only lives in memory for the short TOTP step. It is
  // cleared on back, on expiry, and on unmount. It is never persisted or logged.
  const wrappingKeyRef = useRef<Uint8Array | null>(null);

  useEffect(
    () => () => {
      wrappingKeyRef.current = null;
    },
    [],
  );

  const busy = phase !== 'idle';

  function backToPassword(message: string | null): void {
    setStep('password');
    setPendingToken(null);
    wrappingKeyRef.current = null;
    setCode('');
    setPassword('');
    setFieldErrors({});
    setFormError(message);
  }

  async function handlePassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    const normalized = normalizeUsername(username);
    const nextErrors: FieldErrors = {
      username: usernameError(normalized) ?? undefined,
      password: password.length === 0 ? 'Enter your password.' : undefined,
    };

    setFieldErrors(nextErrors);
    setFormError(null);

    if (Object.values(nextErrors).some((value) => value !== undefined)) {
      return;
    }

    setUsername(normalized);
    setPhase('deriving');

    try {
      const salt = await getSalt(normalized);
      const material = await deriveLoginMaterial(password, salt.salt);
      setPhase('submitting');

      const result = await postLoginPassword(normalized, material.authKey);

      wrappingKeyRef.current = material.wrappingKey;
      setPendingToken(result.pendingToken);
      setPassword('');
      setCode('');
      setStep('totp');
    } catch (error) {
      setFormError(loginErrorMessage(error, 'password'));
    } finally {
      setPhase('idle');
    }
  }

  async function handleCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    const nextErrors: FieldErrors = {
      code: totpCodeError(code) ?? undefined,
    };

    setFieldErrors(nextErrors);
    setFormError(null);

    if (nextErrors.code !== undefined) {
      return;
    }

    const wrappingKey = wrappingKeyRef.current;
    if (pendingToken === null || wrappingKey === null) {
      backToPassword('Login expired. Try again.');
      return;
    }

    setPhase('submitting');

    try {
      const { account } = await postLoginTotp(pendingToken, code);
      const keys = await getKeys();
      await completeLogin(account, keys, wrappingKey);
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        error.code === 'pending_expired'
      ) {
        backToPassword('Login expired. Try again.');
        return;
      }
      setFormError(loginErrorMessage(error, 'totp'));
    } finally {
      setPhase('idle');
    }
  }

  const busyLabel =
    phase === 'deriving'
      ? 'Preparing…'
      : phase === 'submitting'
        ? 'Signing in…'
        : 'Sign in';

  if (step === 'totp') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Enter your code"
        subtitle={`Signing in as ${username}.`}
      >
        <form className="form" onSubmit={handleCode} noValidate aria-busy={busy}>
          <TextField
            id="totp-code"
            label={`${TOTP_DIGITS}-digit code`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={TOTP_DIGITS}
            value={code}
            onChange={(event) =>
              setCode(event.target.value.replace(/\D/g, '').slice(0, TOTP_DIGITS))
            }
            error={fieldErrors.code}
            disabled={busy}
            autoFocus
            required
          />
          {formError !== null && <FormError>{formError}</FormError>}
          <button type="submit" disabled={busy}>
            {busyLabel}
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => backToPassword(null)}
            disabled={busy}
          >
            Back
          </button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      serverName={config.serverName}
      title="Sign in"
      subtitle="Use your username, password, and authenticator code."
    >
      <form className="form" onSubmit={handlePassword} noValidate aria-busy={busy}>
        {flash !== null && <FormNotice>{flash}</FormNotice>}
        <TextField
          id="username"
          label="Username"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          error={fieldErrors.username}
          disabled={busy}
          autoFocus
          required
        />
        <TextField
          id="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={fieldErrors.password}
          disabled={busy}
          required
        />
        {formError !== null && <FormError>{formError}</FormError>}
        <button type="submit" disabled={busy}>
          {busyLabel}
        </button>
      </form>
    </AuthCard>
  );
}
