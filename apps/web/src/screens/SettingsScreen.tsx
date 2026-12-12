import { useCallback, useEffect, useState } from 'react';

import { AppLink } from '../components/AppLink';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { clearLocalData } from '../db/clear';
import { buildLocalExport, downloadLocalExport } from '../export/export';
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
type SettingsDialog = 'export' | 'clear' | null;

const PUSH_ERROR_TEXT: Readonly<Record<PushClientErrorCode, string>> = {
  unsupported: 'This browser does not support notifications.',
  permission_denied:
    'Notifications are blocked. Allow them in your browser settings, then try again.',
  subscribe_failed: 'Could not enable notifications on this device. Try again.',
  server_failed: 'The server could not save this device. Try again.',
};

const UNSUPPORTED_TEXT = 'This browser does not support notifications.';

const IOS_INSTALL_TEXT =
  'On iPhone and iPad, install this app first: tap Share, then Add to Home Screen. Then enable notifications here.';

const PUSH_PRIVACY_NOTE =
  'Notifications never include message text. The server sends an empty signal and the app shows a generic alert.';

const EXPORT_ERROR_TEXT =
  'Could not create the export on this device. Try again.';
const EXPORT_DONE_TEXT =
  'Export downloaded. The file is not encrypted, so keep it somewhere safe.';
const CLEAR_ERROR_TEXT =
  'Could not clear this device. Nothing was removed. Try again.';
const CLEAR_LOGOUT_ERROR_TEXT =
  'This device was cleared, but signing out failed. Try again.';
const CLEAR_PUSH_WARNING_TEXT =
  'This device was cleared, but notifications could not be turned off here. You can turn them off in your browser settings.';

function pushErrorText(error: unknown): string {
  if (error instanceof PushClientError) {
    return PUSH_ERROR_TEXT[error.code];
  }
  return 'Could not update notifications on this device. Try again.';
}

/**
 * Read-only account details, this device's notification opt-in, a local
 * plaintext export, and a full local-data wipe. Nothing here changes the
 * account on the server except the ordinary logout request.
 */
export function SettingsScreen() {
  const { config, session, logout, setFlash } = useApp();

  const [pushState, setPushState] = useState<PushState>('checking');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [dialog, setDialog] = useState<SettingsDialog>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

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

  const openExport = useCallback((): void => {
    setExportError(null);
    setExportNotice(null);
    setDialog('export');
  }, []);

  const closeExport = useCallback((): void => {
    setDialog(null);
    setExportError(null);
  }, []);

  const handleExport = useCallback(async (): Promise<void> => {
    if (session === null || exportBusy) {
      return;
    }

    setExportBusy(true);
    setExportError(null);

    try {
      const exportDocument = await buildLocalExport({
        serverName: config.serverName,
        username: session.account.username,
      });
      downloadLocalExport(exportDocument);
      setDialog(null);
      setExportNotice(EXPORT_DONE_TEXT);
    } catch {
      setExportError(EXPORT_ERROR_TEXT);
    } finally {
      setExportBusy(false);
    }
  }, [config.serverName, exportBusy, session]);

  const openClear = useCallback((): void => {
    setClearError(null);
    setDialog('clear');
  }, []);

  const closeClear = useCallback((): void => {
    setDialog(null);
    setClearError(null);
  }, []);

  const handleClearDevice = useCallback(async (): Promise<void> => {
    if (clearBusy) {
      return;
    }

    setClearBusy(true);
    setClearError(null);

    // Stop this device receiving pushes before its local state and session go
    // away. This is best effort: a push failure must not block the wipe.
    let pushUnsubscribeFailed = false;
    try {
      await unsubscribeFromPush();
    } catch {
      pushUnsubscribeFailed = true;
    }

    try {
      await clearLocalData();
    } catch {
      setClearError(CLEAR_ERROR_TEXT);
      setClearBusy(false);
      return;
    }

    try {
      await logout();
    } catch {
      setClearError(CLEAR_LOGOUT_ERROR_TEXT);
      setClearBusy(false);
      return;
    }

    if (pushUnsubscribeFailed) {
      // Logout routes to the login screen, which is where this notice shows.
      setFlash(CLEAR_PUSH_WARNING_TEXT);
    }
  }, [clearBusy, logout, setFlash]);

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

      <section className="settings-section" aria-labelledby="settings-export-title">
        <h2 id="settings-export-title">Export</h2>
        <p className="settings-description">
          Download one JSON file with every message, channel, member, read
          marker, and cached media file stored on this device.
        </p>
        <p className="settings-note">
          The file is not encrypted. Anyone who opens it can read everything in
          it. Queued messages that have not been sent and cached keys are not
          included.
        </p>
        {exportNotice !== null && (
          <p className="notice notice-info settings-action-note" role="status">
            {exportNotice}
          </p>
        )}
        <button
          type="button"
          className="button-secondary settings-action"
          onClick={openExport}
        >
          Export this device
        </button>
      </section>

      <section
        className="settings-section settings-danger-section"
        aria-labelledby="settings-device-title"
      >
        <h2 id="settings-device-title">This device</h2>
        <p className="settings-description">
          Remove all local messages, channels, members, cached media, and cached
          keys from this browser, then sign out.
        </p>
        <p className="settings-note">
          Your account and messages stay on the server. This cannot be undone on
          this device.
        </p>
        <button
          type="button"
          className="button-danger settings-action"
          onClick={openClear}
        >
          Log out and clear this device
        </button>
      </section>

      {dialog === 'export' && (
        <ConfirmDialog
          title="Export this device?"
          confirmLabel="Download export"
          busyLabel="Preparing export…"
          busy={exportBusy}
          error={exportError}
          onConfirm={() => void handleExport()}
          onCancel={closeExport}
        >
          <p>
            This creates one JSON file with every message, channel, member, read
            marker, and cached media file stored on this device for{' '}
            <strong>{session.account.username}</strong>.
          </p>
          <p className="notice notice-error">
            The export is not encrypted. Anyone who opens the file can read
            everything in it.
          </p>
          <p className="settings-note">
            Queued messages that have not been sent and cached keys are not
            included.
          </p>
        </ConfirmDialog>
      )}

      {dialog === 'clear' && (
        <ConfirmDialog
          title="Log out and clear this device?"
          confirmLabel="Log out and clear"
          busyLabel="Clearing this device…"
          busy={clearBusy}
          error={clearError}
          danger
          onConfirm={() => void handleClearDevice()}
          onCancel={closeClear}
        >
          <p>
            This removes every message, channel, member, cached media file, and
            cached key from this browser. It cannot be undone.
          </p>
          <p className="settings-note">
            Your account and messages stay on the server. The installed app stays
            available.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
