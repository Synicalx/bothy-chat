// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Push notification copy.
 *
 * Push requests carry no payload, so the notification can only say that a new
 * message exists. The title uses the instance name when `/api/config` is
 * reachable; otherwise it falls back to a generic string. The body is always
 * generic and never names a sender, channel, or message.
 */

export const NOTIFICATION_FALLBACK_TITLE = 'New message';
export const NOTIFICATION_BODY = 'Open the app to read it.';

export function notificationTitle(serverName: string | null): string {
  if (serverName === null) {
    return NOTIFICATION_FALLBACK_TITLE;
  }
  return `${serverName} · ${NOTIFICATION_FALLBACK_TITLE}`;
}
