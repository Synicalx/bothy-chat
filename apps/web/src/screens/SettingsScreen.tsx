import { useCallback, useEffect, useState } from 'react';

import { AppLink } from '../components/AppLink';
import {
  getPushSubscription,
  isIos,
  isPushSupported,
  isStandalone,
  PushClientError,
  subscribeToPush,
  unsubscribeFromPush,
  type PushClientErrorCode,
} from '../push/push';
import { useApp } from '../state/app';

type PushState = 'checking' | 'subscribed' | 'unsubscribed';

const PUSH_ERROR_TEXT: Readonly<Record<PushClientErrorCode, string>> = {
  unsupported: 'This browser does not support notifications.',
  permission_denied:
    'Notifications are blocked. Allow them in your browser settings, then try again.',
  subscribe_failed: 'Could not enable notifications on this device. Try again.',
  server_failed: 'Bothy could not save this device. Try again.',
};

const UNSUPPORTED_TEXT = 'This browser does not support notifications.';

const IOS_INSTALL_TEXT =
  'On iPhone and iPad, install Bothy first: tap Share, then Add to Home Screen. Then enable notifications here.';

const PUSH_PRIVACY_NOTE =
  'Notifications never include message text. The server sends an empty signal and the app shows a generic alert.';

function pushErrorText(error: unknown): string {
  if (error instanceof PushClientError) {
    return PUSH_ERROR_TEXT[error.code];
  }
  return 'Could not update notifications on this device. Try again.';
}

/**
 * Read-only account details plus this device's notification opt-in.
 *
 * The screen only offers controls the instance and browser can actually
 * support: no push config means no section, an unsupported browser gets a
 * sentence, and iOS before installation gets the manual install path.
 */
export function SettingsScreen() {
  const { config, session, logout } = useApp();

  const [pushState, setPushState] = useState<PushState>('checking');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const pushPublicKey =
    config.pushEnabled && config.vapidPublicKey !== undefined
      ? config.vapidPublicKey
      : null;
  const supported = isPushSupported();
  const iosNeedsInstall = isIos() && !isStandalone();
  const canToggle = pushPublicKey !== null && supported && !iosNeedsInstall;

  useEffect(() => {
    if (!canToggle) {
      return undefined;
    }

    let active = true;

    getPushSubscription()
      .then((subscription) => {
        if (active) {
          setPushState(subscription === null ? 'unsubscribed' : 'subscribed');
        }
      })
      .catch(() => {
        if (active) {
          setPushState('unsubscribed');
          setPushError('Could not read this device’s notification state.');
        }
      });

    return () => {
      active = false;
    };
  }, [canToggle]);

  const handleToggle = useCallback(async (): Promise<void> => {
    if (pushPublicKey === null || pushBusy) {
      return;
    }

    setPushBusy(true);
    setPushError(null);

    try {
      if (pushState === 'subscribed') {
        await unsubscribeFromPush();
        setPushState('unsubscribed');
      } else {
        await subscribeToPush(pushPublicKey);
        setPushState('subscribed');
      }
    } catch (error) {
      setPushError(pushErrorText(error));
      try {
        const subscription = await getPushSubscription();
        setPushState(subscription === null ? 'unsubscribed' : 'subscribed');
      } catch {
        setPushState('unsubscribed');
      }
    } finally {
      setPushBusy(false);
    }
  }, [pushBusy, pushPublicKey, pushState]);

  const handleLogout = useCallback(async (): Promise<void> => {
    setLogoutBusy(true);
    try {
      await logout();
    } finally {
      setLogoutBusy(false);
    }
  }, [logout]);

  if (session === null) {
    return null;
  }

  const subscribed = pushState === 'subscribed';
  const toggleDisabled = pushBusy || pushState === 'checking';

  return (
    <section className="card settings-card" aria-labelledby="settings-title">
      <header className="settings-header">
        <AppLink href="/chat" className="settings-back">
          ← Back to chat
        </AppLink>
        <p className="product">{config.serverName}</p>
        <h1 id="settings-title">Settings</h1>
      </header>

      <section className="settings-section" aria-labelledby="settings-account-title">
        <h2 id="settings-account-title">Account</h2>
        <dl className="settings-details">
          <div className="settings-detail">
            <dt>Server</dt>
            <dd>{config.serverName}</dd>
          </div>
          <div className="settings-detail">
            <dt>Username</dt>
            <dd>{session.account.username}</dd>
          </div>
          <div className="settings-detail">
            <dt>Role</dt>
            <dd>{session.account.role === 'admin' ? 'Admin' : 'Member'}</dd>
          </div>
        </dl>
        <button
          type="button"
          className="button-secondary settings-logout"
          onClick={() => void handleLogout()}
          disabled={logoutBusy}
        >
          {logoutBusy ? 'Logging out…' : 'Log out'}
        </button>
      </section>

      {pushPublicKey !== null && (
        <section
          className="settings-section"
          aria-labelledby="settings-notifications-title"
        >
          <h2 id="settings-notifications-title">Notifications</h2>

          {!supported ? (
            <p className="note">{UNSUPPORTED_TEXT}</p>
          ) : iosNeedsInstall ? (
            <p className="notice notice-info">{IOS_INSTALL_TEXT}</p>
          ) : (
            <>
              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <p className="settings-toggle-title">Push notifications</p>
                  <p className="settings-toggle-status" role="status">
                    {pushState === 'checking'
                      ? 'Checking this device…'
                      : subscribed
                        ? 'Notifications are on for this device.'
                        : 'Notifications are off for this device.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={subscribed}
                  aria-label="Push notifications on this device"
                  className="settings-switch"
                  onClick={() => void handleToggle()}
                  disabled={toggleDisabled}
                />
              </div>
              {pushError !== null && (
                <p className="settings-error" role="alert">
                  {pushError}
                </p>
              )}
            </>
          )}

          <p className="settings-note">{PUSH_PRIVACY_NOTE}</p>
        </section>
      )}
    </section>
  );
}
