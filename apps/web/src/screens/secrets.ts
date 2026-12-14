// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Reads a fragment secret without sending it anywhere. Invalid escapes are kept verbatim. */
export function readFragmentSecret(): string | null {
  const hash = window.location.hash;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (raw.length === 0) {
    return null;
  }

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Captures the fragment secret once and immediately replaces the URL with the
 * plain path, so the secret leaves the address bar before paint.
 */
export function useFragmentSecret(plainPath: string): string | null {
  const [secret] = useState<string | null>(() => readFragmentSecret());

  useLayoutEffect(() => {
    if (window.location.hash.length > 0) {
      window.history.replaceState(null, '', plainPath);
    }
  }, [plainPath]);

  return secret;
}

export type SecretValidation<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'valid'; readonly data: T }
  | { readonly status: 'invalid' }
  | { readonly status: 'error' };

/**
 * Validates a fragment secret once. The in-flight promise is reused across
 * StrictMode effect re-runs so a dev double-mount does not double-submit.
 */
export function useSecretValidation<T>(
  secret: string | null,
  validate: (secret: string) => Promise<T>,
  isInvalid: (error: unknown) => boolean,
): { readonly state: SecretValidation<T>; readonly retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const requestRef = useRef<{ readonly key: string; readonly promise: Promise<T> } | null>(
    null,
  );
  const [state, setState] = useState<SecretValidation<T>>(
    secret === null ? { status: 'idle' } : { status: 'loading' },
  );

  useEffect(() => {
    if (secret === null) {
      setState({ status: 'idle' });
      return;
    }

    const key = `${attempt}:${secret}`;
    let active = true;
    let promise: Promise<T>;

    if (requestRef.current?.key === key) {
      promise = requestRef.current.promise;
    } else {
      promise = validate(secret);
      requestRef.current = { key, promise };
    }

    setState({ status: 'loading' });
    promise.then(
      (data) => {
        if (active) {
          setState({ status: 'valid', data });
        }
      },
      (error: unknown) => {
        if (active) {
          setState(isInvalid(error) ? { status: 'invalid' } : { status: 'error' });
        }
      },
    );

    return () => {
      active = false;
    };
  }, [attempt, isInvalid, secret, validate]);

  return {
    state,
    retry: () => setAttempt((current) => current + 1),
  };
}
