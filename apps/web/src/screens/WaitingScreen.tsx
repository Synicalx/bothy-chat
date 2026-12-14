// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useState } from 'react';
import { POLL_INTERVAL_PENDING_KEY_MS, WAITING_ASK_MEMBER_MS } from '@bothy/shared/config';

import { getMembers } from '../api/endpoints';
import type { MemberSummary } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AuthCard } from '../components/AuthCard';
import { MemberList } from '../components/MemberList';
import { KeyServiceError } from '../keys/service';
import { navigate } from '../router';
import { useApp } from '../state/app';

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

/** Pause between polls after a transient failure, abortable on unmount. */
function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    const timer = setTimeout(resolve, POLL_INTERVAL_PENDING_KEY_MS);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The quiet state for a new or reset account with no server key yet. It polls
 * for a grant and shows only accounts, never message content or key details.
 */
export function WaitingScreen() {
  const {
    config,
    session,
    setSession,
    keyMaterial,
    keyStatus,
    setKeyStatus,
    keyService,
  } = useApp();

  const [members, setMembers] = useState<readonly MemberSummary[] | null>(null);
  const [askMember, setAskMember] = useState(false);

  const alreadyHasKeys = keyStatus?.hasKeys === true;

  useEffect(() => {
    if (alreadyHasKeys) {
      navigate('/chat', { replace: true });
    }
  }, [alreadyHasKeys]);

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
        // Otherwise omit the list; waiting still works without it.
      });

    return () => {
      active = false;
    };
  }, [session, setSession]);

  useEffect(() => {
    const timer = setTimeout(() => setAskMember(true), WAITING_ASK_MEMBER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (session === null || alreadyHasKeys) {
      return;
    }

    let active = true;
    const controller = new AbortController();

    async function waitForAccess(): Promise<void> {
      for (;;) {
        try {
          const status = await keyService.waitForGrant(
            keyMaterial.privateKeyBundle,
            POLL_INTERVAL_PENDING_KEY_MS,
            controller.signal,
          );

          if (!active) {
            return;
          }

          setKeyStatus(status);
          if (status.hasKeys) {
            navigate('/chat', { replace: true });
            return;
          }
          if (status.needsUnlock) {
            navigate('/unlock', { replace: true });
            return;
          }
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
            return;
          }
        }

        // No keys and no seal yet: wait one interval and check again.
        await pause(controller.signal);
        if (!active) {
          return;
        }
      }
    }

    void waitForAccess();

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    alreadyHasKeys,
    keyMaterial.privateKeyBundle,
    keyService,
    session,
    setKeyStatus,
    setSession,
  ]);

  if (session === null) {
    return null;
  }

  return (
    <AuthCard serverName={config.serverName} title="A member needs to let you in.">
      <p className="note">
        You can close the app. It will open on next launch once a member has let
        you in.
      </p>
      {askMember && (
        <p className="note waiting-ask">Ask a member to open the app.</p>
      )}
      {members !== null && members.length > 0 && (
        <div className="waiting-members">
          <MemberList
            members={members}
            currentAccountId={session.account.id}
            dimmed
          />
        </div>
      )}
    </AuthCard>
  );
}
