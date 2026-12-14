// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Small platform predicates shared by the push client, the install prompt, and
 * the settings screen. They never touch storage or the network.
 */

/** iOS and iPadOS (including desktop-mode iPads that report a Mac UA). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }

  if (/iPad|iPhone|iPod/.test(navigator.userAgent)) {
    return true;
  }

  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

/** True when the app is running as an installed PWA, not a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  ) {
    return true;
  }

  return (navigator as Navigator & { readonly standalone?: boolean }).standalone === true;
}
