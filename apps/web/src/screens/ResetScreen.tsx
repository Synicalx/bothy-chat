// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useState, type FormEvent } from 'react';
import { encodeBase32, generateTotpSecret } from '@bothy/shared/crypto';

import { postReset, postResetValidate } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AppLink } from '../components/AppLink';
import { AuthCard } from '../components/AuthCard';
import { AuthenticatorSetup } from '../components/AuthenticatorSetup';
import { FormError, TextField } from '../components/Form';
import { PasswordFields } from '../components/PasswordFields';
import { clearKeyCache } from '../db/key-store';
import { createAccountMaterial } from '../keys/material';
import { navigate } from '../router';
import { useApp } from '../state/app';
import { useFragmentSecret, useSecretValidation } from './secrets';
import {
  confirmPasswordError,
  passwordError,
  totpCodeError,
} from './validation';

type Step = 'account' | 'authenticator';
type Phase = 'idle' | 'preparing' | 'submitting';

interface FieldErrors {
  readonly password?: string;
  readonly confirmPassword?: string;
  readonly code?: string;
}

function isResetInvalid(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'reset_invalid';
}

export function ResetScreen() {
  const {
    config,
    setFlash,
    setKeyMaterial,
    setKeyStatus,
  } = useApp();
  const token = useFragmentSecret('/reset');
  const { state, retry } = useSecretValidation(token, postResetValidate, isResetInvalid);

  const [step, setStep] = useState<Step>('account');
  const [phase, setPhase] = useState<Phase>('idle');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  const busy = phase !== 'idle';

  if (token === null || state.status === 'idle') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Reset link missing"
        subtitle="This reset link is missing its token."
        footer={<AppLink href="/login">Sign in</AppLink>}
      />
    );
  }

  if (state.status === 'loading') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Checking your reset link"
        subtitle="This only takes a moment."
      >
        <p className="loading-text" role="status">
          Checking the reset link…
        </p>
      </AuthCard>
    );
  }

  if (state.status === 'invalid' || completed) {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Reset link no longer valid"
        subtitle="This reset link is no longer valid."
        footer={<AppLink href="/login">Sign in</AppLink>}
      />
    );
  }

  if (state.status === 'error') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Unable to check the reset link"
        subtitle="The server could not be reached."
        footer={<AppLink href="/login">Sign in</AppLink>}
      >
        <FormError>We couldn't reach the server. Try again.</FormError>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </AuthCard>
    );
  }

  const username = state.data.username;
  const resetToken = token;

  function handleContinue(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    const nextErrors: FieldErrors = {
      password: passwordError(password) ?? undefined,
      confirmPassword: confirmPasswordError(password, confirmPassword) ?? undefined,
    };

    setErrors(nextErrors);
    setFormError(null);

    if (Object.values(nextErrors).some((value) => value !== undefined)) {
      return;
    }

    setSecret(encodeBase32(generateTotpSecret()));
    setCode('');
    setStep('authenticator');
  }

  async function handleReset(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    const nextErrors: FieldErrors = {
      password: passwordError(password) ?? undefined,
      confirmPassword: confirmPasswordError(password, confirmPassword) ?? undefined,
      code: totpCodeError(code) ?? undefined,
    };

    setErrors(nextErrors);
    setFormError(null);

    if (Object.values(nextErrors).some((value) => value !== undefined)) {
      return;
    }
    if (secret === null) {
      setStep('account');
      return;
    }

    setPhase('preparing');

    try {
      const material = await createAccountMaterial(password);
      setPhase('submitting');

      await postReset({
        token: resetToken,
        salt: material.salt,
        authKey: material.authKey,
        publicKey: material.publicKey,
        encPrivateKey: material.encPrivateKey,
        totpSecret: secret,
        totpCode: code,
      });

      try {
        await clearKeyCache();
      } catch {
        // The account reset already succeeded; continue to sign-in.
      }

      setKeyMaterial({ wrappingKey: null, privateKeyBundle: null });
      setKeyStatus(null);
      setFlash('Password and authenticator replaced. Sign in.');
      navigate('/login');
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.code === 'reset_invalid') {
          setCompleted(true);
          return;
        }
        if (error.code === 'invalid_credentials') {
          setErrors((current) => ({ ...current, code: 'Code is incorrect.' }));
          return;
        }
        if (error.kind === 'network') {
          setFormError("We couldn't reach the server. Try again.");
          return;
        }
      }
      setFormError('Unable to reset the account. Try again.');
    } finally {
      setPhase('idle');
    }
  }

  const busyLabel =
    phase === 'preparing'
      ? 'Preparing encryption…'
      : phase === 'submitting'
        ? 'Saving…'
        : 'Reset password and authenticator';

  if (step === 'account') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Reset your account"
        subtitle="This reset replaces your password and authenticator. Your history is restored when a member lets you back in."
      >
        <ol className="steps" aria-label="Reset progress">
          <li aria-current="step">Your account</li>
          <li>Authenticator</li>
        </ol>
        <form className="form" onSubmit={handleContinue} noValidate>
          <TextField
            id="username"
            label="Username"
            type="text"
            autoComplete="username"
            value={username}
            readOnly
          />
          <PasswordFields
            password={password}
            confirmPassword={confirmPassword}
            onPasswordChange={setPassword}
            onConfirmPasswordChange={setConfirmPassword}
            passwordError={errors.password}
            confirmError={errors.confirmPassword}
            disabled={busy}
          />
          {formError !== null && <FormError>{formError}</FormError>}
          <button type="submit" disabled={busy}>
            Continue
          </button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      serverName={config.serverName}
      title="Set up your authenticator"
      subtitle="This is the second and final step."
    >
      <ol className="steps" aria-label="Reset progress">
        <li>Your account</li>
        <li aria-current="step">Authenticator</li>
      </ol>
      <form className="form" onSubmit={handleReset} noValidate aria-busy={busy}>
        <TextField
          id="username"
          label="Username"
          type="text"
          autoComplete="username"
          value={username}
          readOnly
        />
        {secret !== null && (
          <AuthenticatorSetup
            issuer={config.serverName}
            account={username}
            secret={secret}
            code={code}
            onCodeChange={setCode}
            disabled={busy}
            error={errors.code}
          />
        )}
        {formError !== null && <FormError>{formError}</FormError>}
        <div className="form-actions">
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setStep('account');
              setSecret(null);
              setCode('');
              setErrors({});
              setFormError(null);
            }}
            disabled={busy}
          >
            Back
          </button>
          <button type="submit" disabled={busy}>
            {busyLabel}
          </button>
        </div>
      </form>
    </AuthCard>
  );
}
