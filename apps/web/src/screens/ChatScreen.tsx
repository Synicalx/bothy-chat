import { useEffect, useState } from 'react';
import { POLL_INTERVAL_HIDDEN_MS } from '@bothy/shared/config';

import { getMembers } from '../api/endpoints';
import type { MemberSummary } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { MemberList } from '../components/MemberList';
import { setCachedAccountId } from '../db/key-store';
import { bootstrapFirstKey } from '../keys/bootstrap';
import { KeyServiceError } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import { navigate } from '../router';
import { useApp } from '../state/app';

type Phase = 'checking' | 'ready' | 'error' | 'redirecting';

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'conflict'
  );
}

/**
 * The session landing. This is a shell, not the M4 chat UI: it proves the
 * device holds a server key and keeps the grant/rotation maintenance loop
 * running. It never shows key versions or per-device key state.
 */
export function ChatScreen() {
  const {
    config,
    session,
    setSession,
    keyMaterial,
    keyStatus,
    setKeyStatus,
    keyService,
    logout,
  } = useApp();

  const [phase, setPhase] = useState<Phase>(
    keyStatus?.hasKeys === true ? 'ready' : 'checking',
  );
  const [attempt, setAttempt] = useState(0);
  const [members, setMembers] = useState<readonly MemberSummary[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session === null) {
      return;
    }

    const account = session.account;
    let active = true;
    let timer: ReturnType<typeof setInterval> | undefined;

    function routeFor(status: KeyStatus): void {
      if (status.hasKeys) {
        return;
      }
      setPhase('redirecting');
      navigate(status.needsUnlock ? '/unlock' : '/waiting', { replace: true });
    }

    function fail(error: unknown): void {
      if (!active) {
        return;
      }
      if (isUnauthorized(error)) {
        setSession(null);
        navigate('/login');
        return;
      }
      setPhase('error');
    }

    async function maintain(): Promise<void> {
      try {
        const status = await keyService.maintain(keyMaterial.privateKeyBundle);
        if (!active) {
          return;
        }
        setKeyStatus(status);
        routeFor(status);
      } catch (error) {
        if (!active) {
          return;
        }
        if (error instanceof KeyServiceError && error.code === 'aborted') {
          return;
        }
        if (isUnauthorized(error)) {
          setSession(null);
          navigate('/login');
        }
        // Transient failures keep the shell in place; the next pass retries.
      }
    }

    async function start(): Promise<void> {
      let status: KeyStatus;

      if (keyStatus === null) {
        setPhase('checking');

        try {
          await setCachedAccountId(account.id);
          status = await keyService.hydrate(keyMaterial.privateKeyBundle);

          if (status.serverKeyVersion === 0 && account.role === 'admin') {
            try {
              await bootstrapFirstKey(
                account.id,
                account.role,
                status.serverKeyVersion,
              );
            } catch (error) {
              if (!isConflict(error)) {
                throw error;
              }
              // Another client (or a duplicate effect) claimed version 1.
            }
            status = await keyService.hydrate(keyMaterial.privateKeyBundle);
          }
        } catch (error) {
          fail(error);
          return;
        }

        if (!active) {
          return;
        }
        setKeyStatus(status);
      } else {
        status = keyStatus;
      }

      if (!status.hasKeys) {
        routeFor(status);
        return;
      }

      setPhase('ready');

      // One pass on mount, then the maintenance interval. Every open client
      // with a key runs this, so grants and rotations finish without prompting.
      await maintain();
      if (!active) {
        return;
      }
      timer = setInterval(() => {
        void maintain();
      }, POLL_INTERVAL_HIDDEN_MS);
    }

    void start();

    return () => {
      active = false;
      if (timer !== undefined) {
        clearInterval(timer);
      }
    };
    // The loop is intentionally bound to the mount (and to an explicit retry).
  }, [attempt]);

  useEffect(() => {
    if (session === null) {
      return;
    }

    let active = true;
    getMembers()
      .then((result) => {
        if (active) {
          setMembers(result.members);
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        if (isUnauthorized(error)) {
          setSession(null);
          navigate('/login');
        }
        // The shell does not depend on the list.
      });

    return () => {
      active = false;
    };
  }, [session, setSession]);

  if (session === null) {
    return null;
  }

  async function handleLogout(): Promise<void> {
    setBusy(true);
    try {
      await logout();
    } finally {
      setBusy(false);
    }
  }

  const ready = phase === 'ready';
  const memberCount = members === null ? null : members.length;

  return (
    <section className="card chat-shell" aria-labelledby="chat-title">
      <header className="chat-shell-header">
        <p className="product">{config.serverName}</p>
        <h1 id="chat-title">You're signed in</h1>
        <p className="lead">
          You're signed in as {session.account.username}.
        </p>
      </header>

      {phase === 'checking' && (
        <p className="note" role="status">
          Opening…
        </p>
      )}

      {phase === 'error' && (
        <div className="chat-shell-status">
          <p className="notice notice-error" role="alert">
            We couldn't finish opening. Check your connection and try again.
          </p>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setPhase('checking');
              setAttempt((current) => current + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}

      {ready && (
        <>
          <p className="note">
            Channels and messages arrive in the next milestone.
          </p>
          {memberCount !== null && memberCount > 0 && (
            <div className="chat-shell-members">
              <p className="note">
                {memberCount} {memberCount === 1 ? 'member' : 'members'} on this
                server.
              </p>
              <MemberList
                members={members ?? []}
                currentAccountId={session.account.id}
              />
            </div>
          )}
        </>
      )}

      {phase === 'redirecting' && <p className="loading-text">Redirecting…</p>}

      <div className="chat-shell-actions">
        <button
          type="button"
          className="button-secondary"
          onClick={() => void handleLogout()}
          disabled={busy}
        >
          {busy ? 'Logging out…' : 'Log out'}
        </button>
      </div>
    </section>
  );
}
