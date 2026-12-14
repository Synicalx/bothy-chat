// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useState, type FormEvent } from 'react';
import { encodeBase32, generateTotpSecret } from '@bothy/shared/crypto';

import { postInviteValidate, postRegister } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AppLink } from '../components/AppLink';
import { AuthCard } from '../components/AuthCard';
import { AuthenticatorSetup } from '../components/AuthenticatorSetup';
import { FormError, TextField } from '../components/Form';
import { PasswordFields } from '../components/PasswordFields';
import { createAccountMaterial } from '../keys/material';
import { navigate } from '../router';
import { useApp } from '../state/app';
import { useFragmentSecret, useSecretValidation } from './secrets';
import {
  confirmPasswordError,
  normalizeUsername,
  passwordError,
  totpCodeError,
  usernameError,
} from './validation';

type Step = 'account' | 'authenticator';
type Phase = 'idle' | 'preparing' | 'submitting';

interface FieldErrors {
  readonly username?: string;
  readonly password?: string;
  readonly confirmPassword?: string;
  readonly code?: string;
}

function isInviteInvalid(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'invite_invalid';
}

const WAITING_COPY =
  'A member needs to let you in before you can read messages. This usually takes a moment.';

export function JoinScreen() {
  const { config, setFlash } = useApp();
  const inviteCode = useFragmentSecret('/join');
  const { state, retry } = useSecretValidation(
    inviteCode,
    postInviteValidate,
    isInviteInvalid,
  );

  const [step, setStep] = useState<Step>('account');
  const [phase, setPhase] = useState<Phase>('idle');
  const [revoked, setRevoked] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const busy = phase !== 'idle';

  if (inviteCode === null) {
    if (!config.joinEnabled) {
      return (
        <AuthCard
          serverName={config.serverName}
          title="Joining is closed"
          subtitle="No active invite. Ask an admin for an invite link."
          footer={<AppLink href="/login">Sign in</AppLink>}
        />
      );
    }

    return (
      <AuthCard
        serverName={config.serverName}
        title="Invite link missing"
        subtitle="This invite link is missing its code."
        footer={<AppLink href="/login">Sign in</AppLink>}
      />
    );
  }

  if (state.status === 'idle') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Invite link missing"
        subtitle="This invite link is missing its code."
        footer={<AppLink href="/login">Sign in</AppLink>}
      />
    );
  }

  if (state.status === 'loading') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Checking your invite"
        subtitle="This only takes a moment."
      >
        <p className="loading-text" role="status">
          Checking the invite…
        </p>
      </AuthCard>
    );
  }

  if (state.status === 'invalid' || revoked) {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Invite no longer valid"
        subtitle="This invite is no longer valid."
        footer={<AppLink href="/login">Sign in</AppLink>}
      />
    );
  }

  if (state.status === 'error') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Unable to check the invite"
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

  const inviteToken = inviteCode;

  function handleContinue(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    const normalized = normalizeUsername(username);
    const nextErrors: FieldErrors = {
      username: usernameError(normalized) ?? undefined,
      password: passwordError(password) ?? undefined,
      confirmPassword: confirmPasswordError(password, confirmPassword) ?? undefined,
    };

    setErrors(nextErrors);
    setFormError(null);

    if (Object.values(nextErrors).some((value) => value !== undefined)) {
      return;
    }

    setUsername(normalized);
    setSecret(encodeBase32(generateTotpSecret()));
    setCode('');
    setStep('authenticator');
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    const normalized = normalizeUsername(username);
    const nextErrors: FieldErrors = {
      username: usernameError(normalized) ?? undefined,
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

      await postRegister({
        inviteCode: inviteToken,
        username: normalized,
        salt: material.salt,
        authKey: material.authKey,
        publicKey: material.publicKey,
        encPrivateKey: material.encPrivateKey,
        totpSecret: secret,
        totpCode: code,
      });

      setFlash('Account created. Sign in with a fresh code.');
      navigate('/login');
    } catch (error) {
      if (error instanceof ApiClientError) {
        if (error.code === 'invite_invalid') {
          setRevoked(true);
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
      setFormError('Unable to create the account. Try again.');
    } finally {
      setPhase('idle');
    }
  }

  const busyLabel =
    phase === 'preparing'
      ? 'Preparing encryption…'
      : phase === 'submitting'
        ? 'Creating account…'
        : 'Create account';

  if (step === 'account') {
    return (
      <AuthCard
        serverName={config.serverName}
        title="Create your account"
        subtitle={WAITING_COPY}
      >
        <ol className="steps" aria-label="Join progress">
          <li aria-current="step">Your account</li>
          <li>Authenticator</li>
        </ol>
        <form className="form" onSubmit={handleContinue} noValidate>
          <TextField
            id="username"
            label="Username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            error={errors.username}
            disabled={busy}
            required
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
      <ol className="steps" aria-label="Join progress">
        <li>Your account</li>
        <li aria-current="step">Authenticator</li>
      </ol>
      <form className="form" onSubmit={handleCreate} noValidate aria-busy={busy}>
        {secret !== null && (
          <AuthenticatorSetup
            issuer={config.serverName}
            account={normalizeUsername(username)}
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
