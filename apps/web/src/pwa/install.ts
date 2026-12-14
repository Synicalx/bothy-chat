// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Install-prompt state shared by the banner component and its tests.
 *
 * The browser event is not in the DOM typings, so the narrow shape the banner
 * actually uses is declared here instead of casting to `any`.
 */

export const INSTALL_DISMISSED_KEY = 'bothy:install-prompt-dismissed';

export const INSTALL_IOS_INSTRUCTIONS =
  'Tap the Share button, then choose Add to Home Screen.';

export function installBannerText(serverName: string): string {
  return `Add ${serverName} to your home screen for quicker access.`;
}

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: readonly string[];
  readonly userChoice: Promise<{
    readonly outcome: 'accepted' | 'dismissed';
    readonly platform: string;
  }>;
  prompt(): Promise<void>;
}

export interface InstallBannerVisibility {
  readonly dismissed: boolean;
  readonly standalone: boolean;
  readonly ios: boolean;
  readonly hasPrompt: boolean;
}

/**
 * The banner is for installable browsers (a captured Chromium prompt) and for
 * iOS, where the prompt is manual. Everything else stays out of the way.
 */
export function shouldShowInstallBanner(input: InstallBannerVisibility): boolean {
  if (input.dismissed || input.standalone) {
    return false;
  }

  return input.ios || input.hasPrompt;
}

export function readInstallDismissed(
  storage: Pick<Storage, 'getItem'> | null,
): boolean {
  if (storage === null) {
    return false;
  }

  try {
    return storage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function markInstallDismissed(
  storage: Pick<Storage, 'setItem'> | null,
): void {
  if (storage === null) {
    return;
  }

  try {
    storage.setItem(INSTALL_DISMISSED_KEY, '1');
  } catch {
    // A full or blocked store only means the banner may show next time.
  }
}
