// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * A thin, static banner shown above the timeline while the network is down.
 * Cached messages stay on screen; nothing is cleared and nothing animates.
 */
export function OfflineBanner() {
  return (
    <p className="offline-banner" role="status">
      You're offline. Showing saved messages.
    </p>
  );
}
