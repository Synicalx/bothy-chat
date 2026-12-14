// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useState, type FormEvent } from 'react';

import { getKeys, getSalt } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AuthCard } from '../components/AuthCard';
import { FormError, TextField } from '../components/Form';
import { setCachedAccountId } from '../db/key-store';
import { deriveLoginMaterial, openPrivateKeyBundle } from '../keys/material';
import { navigate } from '../router';
import { useApp } from '../state/app';

const GENERIC_PASSWORD_ERROR = 'Password is incorrect.';
const UNLOCK_FAILED = 'This device could not be unlocked. Try again.';
const NETWORK_ERROR = "We couldn't reach the server. Try again.";

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

/**
 * Restores the in-memory key material on a device that has a session but no
 * cached private bundle. Password only: the session already passed TOTP.
 */
export function UnlockScreen() {
  const {
    config,
    session,
    setSession,
    keyMaterial,
    setKeyMaterial,
    keyStatus,
    setKeyStatus,
    keyService,
  } = useApp();

  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const hasMaterial = keyMaterial.privateKeyBundle !== null;
  const destination = keyStatus?.hasKeys === true ? '/chat' : '/waiting';

  // Material already lives in memory (for example a second visit in the same
  // tab), so there is nothing to unlock.
  useEffect(() => {
    if (hasMaterial) {
      navigate(destination, { replace: true });
    }
  }, [destination, hasMaterial]);

  if (session === null) {
    return null;
  }

  const account = session.account;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (busy) {
      return;
    }
    if (password.length === 0) {
      setFormError('Enter your password.');
      return;
    }

    setBusy(true);
    setFormError(null);

    try {
      const salt = await getSalt(account.username);
      const { wrappingKey } = await deriveLoginMaterial(password, salt.salt);
      const keys = await getKeys();

      // The key service reads the cached account id for seal AAD.
      await setCachedAccountId(account.id);
      const privateKeyBundle = await openPrivateKeyBundle(
        wrappingKey,
        keys.encPrivateKey,
      );
      const status = await keyService.hydrate(privateKeyBundle);

      if (!status.hasKeys && status.needsUnlock) {
        // The bundle opened but no seal could be opened with it. Stay here and
        // let the user try again without saying why it failed.
        setFormError(UNLOCK_FAILED);
        return;
      }

      setKeyStatus(status);
      setKeyMaterial({ wrappingKey, privateKeyBundle });
      navigate(status.hasKeys ? '/chat' : '/waiting');
    } catch (error) {
      if (isUnauthorized(error)) {
        setSession(null);
        navigate('/login');
        return;
      }
      if (error instanceof ApiClientError && error.kind === 'network') {
        setFormError(NETWORK_ERROR);
        return;
      }
      setFormError(GENERIC_PASSWORD_ERROR);
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  if (hasMaterial) {
    return (
      <section className="card boot-card" role="status" aria-live="polite">
        <p className="loading-text">Redirecting…</p>
      </section>
    );
  }

  return (
    <AuthCard
      serverName={config.serverName}
      title="Unlock this device"
      subtitle="Enter your password to unlock this device."
    >
      <form
        className="form"
        onSubmit={handleSubmit}
        noValidate
        aria-busy={busy}
      >
        <TextField
          id="unlock-password"
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
          autoFocus
          required
        />
        {formError !== null && <FormError>{formError}</FormError>}
        <button type="submit" disabled={busy}>
          {busy ? 'Unlocking…' : formError === UNLOCK_FAILED ? 'Try again' : 'Unlock'}
        </button>
      </form>
    </AuthCard>
  );
}
