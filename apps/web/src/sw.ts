// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/// <reference lib="webworker" />
/**
 * Bothy's service worker.
 *
 * It precaches the built app and shows one generic notification for a Web Push
 * message. Push messages carry no payload: the server never sees or sends
 * message text, so the notification cannot reveal a sender, channel, or body.
 * Opening the app is what decrypts and shows the conversation.
 */
import {
  cleanupOutdatedCaches,
  precacheAndRoute,
  type PrecacheEntry,
} from 'workbox-precaching';

import { PUSH_CONFIG_LOOKUP_TIMEOUT_MS } from '@bothy/shared/config';

import { NOTIFICATION_BODY, notificationTitle } from './pwa/notifications';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

const NOTIFICATION_TAG = 'bothy-message';
const ICON_PATH = '/icons/icon-192.png';
const BADGE_PATH = '/icons/icon-192.png';

/**
 * The config lookup only decorates the title with the instance name. A slow or
 * offline server must not delay the notification, so it is abandoned quickly
 * and the generic title is used.
 */

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function readServerName(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }

  const candidate = (payload as { readonly serverName?: unknown }).serverName;
  if (typeof candidate !== 'string') {
    return null;
  }

  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function fetchServerName(): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    PUSH_CONFIG_LOOKUP_TIMEOUT_MS,
  );

  try {
    const response = await fetch('/api/config', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    return readServerName(await response.json());
  } catch {
    // The notification still shows with its generic title.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A push message has no payload; show one notification and nothing else. */
async function showMessageNotification(): Promise<void> {
  const serverName = await fetchServerName();

  await self.registration.showNotification(notificationTitle(serverName), {
    body: NOTIFICATION_BODY,
    tag: NOTIFICATION_TAG,
    icon: ICON_PATH,
    badge: BADGE_PATH,
    data: { url: self.registration.scope },
  });
}

self.addEventListener('push', (event) => {
  event.waitUntil(showMessageNotification());
});

function isWindowClient(client: Client): client is WindowClient {
  return client.type === 'window';
}

async function focusOrOpenApp(scope: string): Promise<void> {
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });

  for (const client of windows) {
    if (!isWindowClient(client) || client.url.length === 0) {
      continue;
    }

    let sameOrigin = false;
    try {
      sameOrigin = new URL(client.url).origin === self.location.origin;
    } catch {
      sameOrigin = false;
    }

    if (!sameOrigin) {
      continue;
    }

    if (client.url !== scope) {
      try {
        // Navigation returns the new client; fall back to the old one when the
        // browser refuses to navigate an uncontrolled page.
        const navigated = await client.navigate(scope);
        if (navigated !== null) {
          await navigated.focus();
          return;
        }
      } catch {
        // Focusing the existing window is still better than opening a new one.
      }
    }

    await client.focus();
    return;
  }

  await self.clients.openWindow(scope);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(focusOrOpenApp(self.registration.scope));
});
