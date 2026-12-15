// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { KeysResponse, PublicConfig } from '@bothy/shared';

import { fetchPublicConfig } from '../api/config';
import * as endpointsApi from '../api/endpoints';
import type { PublicAccount } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { LoadingScreen } from '../components/LoadingScreen';
import { prepareAccountCache } from '../db/account-cache';
import {
  clearKeyCache,
  idbKeyStore,
} from '../db/key-store';
import { bootstrapFirstKey } from '../keys/bootstrap';
import { openPrivateKeyBundle } from '../keys/material';
import { KeyService, KeyServiceError } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { navigate } from '../router';

/** The signed-in account, or null when no session is valid. */
export interface SessionState {
  readonly account: PublicAccount;
}

/**
 * Decrypted material kept in memory only. Neither value is ever persisted or
 * logged. They are cleared on logout and replaced on the next login.
 */
export interface KeyMaterial {
  readonly wrappingKey: Uint8Array | null;
  readonly privateKeyBundle: Uint8Array | null;
}

export interface AppContextValue {
  readonly config: PublicConfig;
  readonly session: SessionState | null;
  readonly setSession: (session: SessionState | null) => void;
  readonly setupRequired: boolean;
  readonly keyMaterial: KeyMaterial;
  readonly setKeyMaterial: (material: KeyMaterial) => void;
  readonly flash: string | null;
  readonly setFlash: (message: string | null) => void;
  /**
   * Internal routing state for the key screens. Key versions are never
   * rendered as user-facing text.
   */
  readonly keyStatus: KeyStatus | null;
  readonly setKeyStatus: (status: KeyStatus | null) => void;
  /** The service the unlock, waiting, and chat screens drive. */
  readonly keyService: KeyService;
  /** Opens the account bundle, bootstraps the first key if needed, and routes. */
  readonly completeLogin: (
    account: PublicAccount,
    keys: KeysResponse,
    wrappingKey: Uint8Array,
  ) => Promise<void>;
  /** Best-effort server logout, then clears local key state and routes to login. */
  readonly logout: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (value === null) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return value;
}

type BootStatus = 'loading' | 'ready' | 'error';

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

function BootLoading() {
  return <LoadingScreen />;
}

function BootError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section className="card boot-card" role="alert">
      <h1>Unable to load the server</h1>
      <p className="lead">
        The app could not reach the server. Check your connection and try again.
      </p>
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </section>
  );
}

export function AppProvider({ children }: { readonly children: ReactNode }) {
  const [bootStatus, setBootStatus] = useState<BootStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);
  const [session, setSession] = useState<SessionState | null>(null);
  const [keyMaterial, setKeyMaterial] = useState<KeyMaterial>({
    wrappingKey: null,
    privateKeyBundle: null,
  });
  const [flash, setFlash] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null);

  const keyService = useMemo(() => new KeyService(endpointsApi, idbKeyStore), []);

  useEffect(() => {
    if (config !== null) {
      document.title = config.serverName;
    }
  }, [config]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setBootStatus('loading');

    async function boot(): Promise<void> {
      try {
        const loadedConfig = await fetchPublicConfig(controller.signal);
        if (!active) {
          return;
        }

        // `/api/config` already carries setupRequired. Do not spend the
        // tightly rate-limited `/api/setup` budget on every boot.
        const setupRequired = loadedConfig.setupRequired;

        let account: PublicAccount | null = null;
        try {
          account = (await endpointsApi.getSession()).account;
        } catch (error) {
          if (!isUnauthorized(error)) {
            throw error;
          }
        }

        if (!active) {
          return;
        }

        if (account !== null) {
          await prepareAccountCache(account.id);
          if (!active) {
            return;
          }
        }

        setConfig(loadedConfig);
        setSetupRequired(setupRequired);
        setSession(account === null ? null : { account });
        setBootStatus('ready');
      } catch {
        if (active) {
          setBootStatus('error');
        }
      }
    }

    void boot();

    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt]);

  const retryBoot = useCallback(() => {
    setBootStatus('loading');
    setAttempt((current) => current + 1);
  }, []);

  const completeLogin = useCallback(
    async (
      account: PublicAccount,
      keys: KeysResponse,
      wrappingKey: Uint8Array,
    ): Promise<void> => {
      // The cache is bound to this account before any seal can be opened.
      await prepareAccountCache(account.id);

      const privateKeyBundle = await openPrivateKeyBundle(
        wrappingKey,
        keys.encPrivateKey,
      );

      // Bootstrap version 1 if this is the first admin sign-in. No-op for
      // members and for a server that already has a key.
      await bootstrapFirstKey(account.id, account.role, keys.keyVersion);

      setKeyMaterial({ wrappingKey, privateKeyBundle });

      let status: KeyStatus;
      try {
        status = await keyService.hydrate(privateKeyBundle);
      } catch (error) {
        if (error instanceof KeyServiceError && error.code === 'account_unknown') {
          try {
            status = await keyService.hydrate(privateKeyBundle);
          } catch (retryError) {
            setKeyMaterial({ wrappingKey: null, privateKeyBundle: null });
            throw retryError;
          }
        } else {
          setKeyMaterial({ wrappingKey: null, privateKeyBundle: null });
          throw error;
        }
      }

      setKeyStatus(status);
      setSession({ account });

      if (status.needsUnlock) {
        navigate('/unlock');
      } else if (status.hasKeys) {
        navigate('/chat');
      } else {
        navigate('/waiting');
      }
    },
    [keyService],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await endpointsApi.postLogout();
    } catch {
      // Local state is still cleared when the server cannot be reached.
    }

    try {
      await clearKeyCache();
    } catch {
      // Clearing in-memory state below still signs this tab out.
    }

    setKeyMaterial({ wrappingKey: null, privateKeyBundle: null });
    setKeyStatus(null);
    setSession(null);
    setFlash(null);
    navigate('/login');
  }, []);

  if (bootStatus === 'error') {
    return <BootError onRetry={retryBoot} />;
  }

  if (bootStatus !== 'ready' || config === null) {
    return <BootLoading />;
  }

  const value: AppContextValue = {
    config,
    session,
    setSession,
    setupRequired,
    keyMaterial,
    setKeyMaterial,
    flash,
    setFlash,
    keyStatus,
    setKeyStatus,
    keyService,
    completeLogin,
    logout,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export { AppContext };
