// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useCallback, useEffect, useState } from 'react';

import {
  INSTALL_IOS_INSTRUCTIONS,
  installBannerText,
  markInstallDismissed,
  readInstallDismissed,
  shouldShowInstallBanner,
  type BeforeInstallPromptEvent,
} from '../pwa/install';
import { isIos, isStandalone } from '../pwa/platform';

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

interface InstallPromptProps {
  readonly serverName: string;
}

/**
 * A dismissible install banner. Chromium supplies `beforeinstallprompt`; iOS
 * gets the manual Share sheet instructions. The dismissal is remembered, and
 * nothing renders when the app is already installed or cannot be installed.
 */
export function InstallPrompt({ serverName }: InstallPromptProps) {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(
    null,
  );
  const [dismissed, setDismissed] = useState(() =>
    readInstallDismissed(browserStorage()),
  );
  const [installing, setInstalling] = useState(false);

  const ios = isIos();
  const standalone = isStandalone();

  useEffect(() => {
    if (dismissed || standalone) {
      return undefined;
    }

    function handlePrompt(event: Event): void {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    }

    window.addEventListener('beforeinstallprompt', handlePrompt);
    return () => {
      window.removeEventListener('beforeinstallprompt', handlePrompt);
    };
  }, [dismissed, standalone]);

  const dismiss = useCallback((): void => {
    markInstallDismissed(browserStorage());
    setDismissed(true);
    setPromptEvent(null);
  }, []);

  const install = useCallback(async (): Promise<void> => {
    const event = promptEvent;
    if (event === null) {
      return;
    }

    setInstalling(true);
    try {
      await event.prompt();
      await event.userChoice;
    } catch {
      // A cancelled or failed prompt leaves the app untouched.
    } finally {
      setInstalling(false);
      dismiss();
    }
  }, [promptEvent, dismiss]);

  const visible = shouldShowInstallBanner({
    dismissed,
    standalone,
    ios,
    hasPrompt: promptEvent !== null,
  });

  if (!visible) {
    return null;
  }

  return (
    <aside className="install-banner" aria-label={`Install ${serverName}`}>
      <div className="install-banner-text">
        <p className="install-banner-title">Install {serverName}</p>
        <p className="install-banner-note">
          {ios ? INSTALL_IOS_INSTRUCTIONS : installBannerText(serverName)}
        </p>
      </div>
      <div className="install-banner-actions">
        {!ios && (
          <button
            type="button"
            className="install-banner-install"
            onClick={() => void install()}
            disabled={installing}
          >
            {installing ? 'Installing…' : 'Install'}
          </button>
        )}
        <button
          type="button"
          className="button-secondary install-banner-dismiss"
          aria-label="Dismiss install prompt"
          onClick={dismiss}
        >
          ×
        </button>
      </div>
    </aside>
  );
}
