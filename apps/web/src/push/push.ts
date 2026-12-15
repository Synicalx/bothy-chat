// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { deletePushSubscribe, postPushSubscribe } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { isIos, isStandalone } from '../pwa/platform';

export { isIos, isStandalone };

export type PushClientErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'push_service_unavailable'
  | 'subscribe_blocked'
  | 'subscribe_stale'
  | 'subscribe_failed'
  | 'read_failed'
  | 'server_failed';

/**
 * A deliberately small, user-safe push failure. It never carries a browser
 * error message, an endpoint, or a key, so nothing sensitive can reach the UI
 * or a log.
 */
export class PushClientError extends Error {
  readonly code: PushClientErrorCode;

  constructor(code: PushClientErrorCode) {
    super(code);
    this.name = 'PushClientError';
    this.code = code;
  }
}

/** An uncompressed P-256 public key is 65 bytes: prefix byte plus x and y. */
const VAPID_PUBLIC_KEY_BYTES = 65;

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

export function isPushSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  );
}

export function isNotificationGranted(): boolean {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

/**
 * Decodes the base64url VAPID key returned by `/api/config` into the bytes
 * `applicationServerKey` expects. Malformed input fails before subscribing.
 */
export function decodeVapidPublicKey(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.trim();

  if (!BASE64URL_PATTERN.test(normalized)) {
    throw new PushClientError('subscribe_failed');
  }

  const standard = normalized.replace(/-/g, '+').replace(/_/g, '/');
  const padding = (4 - (standard.length % 4)) % 4;

  let binary: string;
  try {
    binary = atob(standard + '='.repeat(padding));
  } catch {
    throw new PushClientError('subscribe_failed');
  }

  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  if (bytes.length !== VAPID_PUBLIC_KEY_BYTES) {
    throw new PushClientError('subscribe_failed');
  }

  return bytes;
}

function toBase64Url(value: ArrayBuffer): string {
  const bytes = new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Safe error name extraction; browser DOMExceptions are not always Errors. */
function errorName(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof (error as { readonly name?: unknown }).name === 'string'
  ) {
    return (error as { readonly name: string }).name;
  }
  return '';
}

/** Map a browser subscription rejection to a safe, specific client code. */
function subscribeFailure(error: unknown): PushClientError {
  switch (errorName(error)) {
    case 'NotAllowedError':
      return new PushClientError('subscribe_blocked');
    case 'AbortError':
      return new PushClientError('push_service_unavailable');
    case 'InvalidStateError':
      return new PushClientError('subscribe_stale');
    case 'NotSupportedError':
    case 'NotSupportedException':
      return new PushClientError('unsupported');
    default:
      return new PushClientError('subscribe_failed');
  }
}

/** Map a failed subscription read without overstating what went wrong. */
function readFailure(error: unknown): PushClientError {
  switch (errorName(error)) {
    case 'AbortError':
      return new PushClientError('push_service_unavailable');
    case 'NotSupportedError':
    case 'NotSupportedException':
      return new PushClientError('unsupported');
    default:
      return new PushClientError('read_failed');
  }
}

/** The current device subscription, or null when this device has none. */
export async function getPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch (error) {
    throw readFailure(error);
  }
}

async function discardSubscription(subscription: PushSubscription): Promise<void> {
  try {
    await subscription.unsubscribe();
  } catch {
    // The local subscription is still unusable; the server row will expire.
  }
}

/**
 * Asks for notification permission when needed, subscribes this device, and
 * registers the subscription with the server. A server failure removes the
 * local subscription again so the toggle cannot claim a state the server does
 * not know about.
 */
export async function subscribeToPush(publicKey: string): Promise<PushSubscription> {
  if (!isPushSupported()) {
    throw new PushClientError('unsupported');
  }

  if (Notification.permission !== 'granted') {
    if (Notification.permission !== 'default') {
      throw new PushClientError('permission_denied');
    }

    let permission: NotificationPermission;
    try {
      permission = await Notification.requestPermission();
    } catch {
      throw new PushClientError('permission_denied');
    }

    if (permission !== 'granted') {
      throw new PushClientError('permission_denied');
    }
  }

  const applicationServerKey = decodeVapidPublicKey(publicKey);

  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.ready;
  } catch {
    throw new PushClientError('subscribe_failed');
  }

  const options: PushSubscriptionOptionsInit = {
    userVisibleOnly: true,
    applicationServerKey,
  };

  let subscription: PushSubscription;
  try {
    subscription = await registration.pushManager.subscribe(options);
  } catch (error) {
    if (errorName(error) === 'InvalidStateError') {
      // A subscription created with a previous VAPID key blocks a new one.
      // Drop it and retry once with the current key.
      try {
        const existing = await registration.pushManager.getSubscription();
        if (existing !== null) {
          await existing.unsubscribe();
        }
        subscription = await registration.pushManager.subscribe(options);
      } catch (retryError) {
        throw subscribeFailure(retryError);
      }
    } else {
      throw subscribeFailure(error);
    }
  }

  const p256dh = subscription.getKey('p256dh');
  const auth = subscription.getKey('auth');

  if (p256dh === null || auth === null) {
    await discardSubscription(subscription);
    throw new PushClientError('subscribe_failed');
  }

  try {
    await postPushSubscribe({
      endpoint: subscription.endpoint,
      keys: {
        p256dh: toBase64Url(p256dh),
        auth: toBase64Url(auth),
      },
    });
  } catch {
    await discardSubscription(subscription);
    throw new PushClientError('server_failed');
  }

  return subscription;
}

/**
 * Removes this device from the server and then drops the local subscription.
 * A subscription the server no longer knows about still gets removed locally.
 */
export async function unsubscribeFromPush(): Promise<void> {
  const subscription = await getPushSubscription();

  if (subscription === null) {
    return;
  }

  let serverFailed = false;
  try {
    await deletePushSubscribe({ endpoint: subscription.endpoint });
  } catch (error) {
    // A missing row is the desired end state, so only other failures surface.
    const alreadyMissing =
      error instanceof ApiClientError &&
      error.kind === 'api' &&
      error.code === 'not_found';
    serverFailed = !alreadyMissing;
  }

  const removed = await subscription.unsubscribe();
  if (!removed) {
    throw new PushClientError('subscribe_failed');
  }

  if (serverFailed) {
    throw new PushClientError('server_failed');
  }
}
