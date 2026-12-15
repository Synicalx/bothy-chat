// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * A tiny history router. It has no dependency and works in the browser and in
 * jsdom: `navigate` drives `history` and dispatches a synthetic event, while
 * `useRoute` subscribes to that event and to `popstate`.
 *
 * Query strings are ignored for matching. Fragment secrets are read by the
 * join and reset screens directly and are stripped before routing matters.
 */

import { useSyncExternalStore } from 'react';

export interface Route {
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
}

export const ROUTE_CHANGED_EVENT = 'bothy:route';

const EXACT_PATHS: ReadonlySet<string> = new Set([
  '/',
  '/setup',
  '/join',
  '/reset',
  '/login',
  '/unlock',
  '/waiting',
  '/chat',
  '/settings',
  '/audit',
]);

const CHANNEL_PATTERN = /^\/channels\/([^/]+)$/;

function pathnameOf(path: string): string {
  const queryIndex = path.indexOf('?');
  const hashIndex = path.indexOf('#');
  let end = path.length;

  if (queryIndex >= 0) {
    end = Math.min(end, queryIndex);
  }
  if (hashIndex >= 0) {
    end = Math.min(end, hashIndex);
  }

  const pathname = path.slice(0, end);
  return pathname.length > 0 ? pathname : '/';
}

function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Matches a pathname to a route. Unknown paths are returned unchanged. */
export function matchRoute(path: string): Route {
  const pathname = pathnameOf(path);

  if (EXACT_PATHS.has(pathname)) {
    return { path: pathname, params: {} };
  }

  const channel = CHANNEL_PATTERN.exec(pathname);
  if (channel?.[1] !== undefined) {
    return { path: '/channels/:id', params: { id: decodeParam(channel[1]) } };
  }

  return { path: pathname, params: {} };
}

/** True for a known route pattern, including the channel timeline pattern. */
export function isKnownRoute(path: string): boolean {
  return path === '/channels/:id' || EXACT_PATHS.has(path);
}

function currentLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function notify(): void {
  window.dispatchEvent(new Event(ROUTE_CHANGED_EVENT));
}

export function navigate(path: string, options?: { replace?: boolean }): void {
  if (options?.replace === true) {
    window.history.replaceState(null, '', path);
  } else {
    window.history.pushState(null, '', path);
  }
  notify();
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(ROUTE_CHANGED_EVENT, onChange);
  window.addEventListener('popstate', onChange);

  return () => {
    window.removeEventListener(ROUTE_CHANGED_EVENT, onChange);
    window.removeEventListener('popstate', onChange);
  };
}

/** The current route. Re-renders after `navigate` or a popstate event. */
export function useRoute(): Route {
  const location = useSyncExternalStore(subscribe, currentLocation, currentLocation);
  return matchRoute(location);
}
