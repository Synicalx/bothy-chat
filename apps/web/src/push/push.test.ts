// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiClientError } from '../api/transport';
import {
  decodeVapidPublicKey,
  getPushSubscription,
  isIos,
  isNotificationGranted,
  isPushSupported,
  isStandalone,
  PushClientError,
  subscribeToPush,
  unsubscribeFromPush,
} from './push';

const mocks = vi.hoisted(() => ({
  postPushSubscribe: vi.fn(),
  deletePushSubscribe: vi.fn(),
}));

vi.mock('../api/endpoints', () => ({
  postPushSubscribe: mocks.postPushSubscribe,
  deletePushSubscribe: mocks.deletePushSubscribe,
}));

const ENDPOINT = 'https://push.example.test/subscription/abc';
const VAPID_KEY = 'A'.repeat(87);

interface FakeSubscriptionOptions {
  readonly endpoint?: string;
  readonly p256dh?: ArrayBuffer | null;
  readonly auth?: ArrayBuffer | null;
  readonly unsubscribeResult?: boolean;
}

function keyBytes(length: number, fill: number): ArrayBuffer {
  return new Uint8Array(length).fill(fill).buffer;
}

interface FakeSubscription {
  readonly subscription: PushSubscription;
  readonly unsubscribe: ReturnType<typeof vi.fn>;
}

function makeSubscription(options: FakeSubscriptionOptions = {}): FakeSubscription {
  const unsubscribe = vi.fn(async () => options.unsubscribeResult ?? true);
  const p256dh =
    options.p256dh === undefined ? keyBytes(65, 0x11) : options.p256dh;
  const auth = options.auth === undefined ? keyBytes(16, 0x22) : options.auth;

  const subscription = {
    endpoint: options.endpoint ?? ENDPOINT,
    expirationTime: null,
    options: { userVisibleOnly: true },
    getKey: (name: PushEncryptionKeyName): ArrayBuffer | null =>
      name === 'p256dh' ? p256dh : name === 'auth' ? auth : null,
    toJSON: () => ({ endpoint: options.endpoint ?? ENDPOINT }),
    unsubscribe,
  } as unknown as PushSubscription;

  return { subscription, unsubscribe };
}

interface FakePushManager {
  readonly getSubscription: ReturnType<typeof vi.fn>;
  readonly subscribe: ReturnType<typeof vi.fn>;
}

function installServiceWorker(
  subscription: PushSubscription | null,
  subscribeImpl?: () => Promise<PushSubscription>,
): FakePushManager {
  const pushManager = {
    getSubscription: vi.fn(async () => subscription),
    subscribe: vi.fn(
      subscribeImpl ??
        (async () => {
          if (subscription === null) {
            throw new Error('no subscription');
          }
          return subscription;
        }),
    ),
    permissionState: vi.fn(async () => 'granted'),
  };

  const registration = { pushManager } as unknown as ServiceWorkerRegistration;
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve(registration) },
  });

  return pushManager;
}

function stubPushSupport(permission: NotificationPermission = 'granted'): void {
  vi.stubGlobal('PushManager', class FakePushManager {});
  vi.stubGlobal('Notification', {
    permission,
    requestPermission: vi.fn(async () => permission),
  });
}

function stubPermissionRequest(result: NotificationPermission): ReturnType<typeof vi.fn> {
  const requestPermission = vi.fn(async () => result);
  vi.stubGlobal('PushManager', class FakePushManager {});
  vi.stubGlobal('Notification', { permission: 'default', requestPermission });
  return requestPermission;
}

beforeEach(() => {
  mocks.postPushSubscribe.mockReset();
  mocks.deletePushSubscribe.mockReset();
  mocks.postPushSubscribe.mockResolvedValue(undefined);
  mocks.deletePushSubscribe.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

describe('push support detection', () => {
  it('reports unsupported without the browser APIs', () => {
    expect(isPushSupported()).toBe(false);
    expect(isNotificationGranted()).toBe(false);
  });

  it('reports support and granted permission once all APIs exist', () => {
    stubPushSupport('granted');
    installServiceWorker(null);

    expect(isPushSupported()).toBe(true);
    expect(isNotificationGranted()).toBe(true);
  });

  it('does not treat a default permission as granted', () => {
    stubPushSupport('default');
    installServiceWorker(null);

    expect(isNotificationGranted()).toBe(false);
  });

  it('detects iOS user agents and installed display mode', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    );
    expect(isIos()).toBe(true);

    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );
    expect(isStandalone()).toBe(true);
  });

  it('treats a desktop browser tab as not standalone', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64)',
    );
    expect(isIos()).toBe(false);
    expect(isStandalone()).toBe(false);
  });
});

describe('decodeVapidPublicKey', () => {
  it('decodes a 65 byte base64url key', () => {
    const decoded = decodeVapidPublicKey(VAPID_KEY);
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(decoded).toHaveLength(65);
  });

  it('rejects a key of the wrong length', () => {
    expect(() => decodeVapidPublicKey('A'.repeat(86))).toThrow(PushClientError);
  });

  it('rejects characters outside base64url', () => {
    expect(() => decodeVapidPublicKey(`${'A'.repeat(86)}+`)).toThrow(
      PushClientError,
    );
  });
});

describe('getPushSubscription', () => {
  it('returns null without push support', async () => {
    await expect(getPushSubscription()).resolves.toBeNull();
  });

  it('returns the current device subscription', async () => {
    stubPushSupport();
    const { subscription } = makeSubscription();
    installServiceWorker(subscription);

    await expect(getPushSubscription()).resolves.toBe(subscription);
  });

  it('returns null when the device has no subscription', async () => {
    stubPushSupport();
    installServiceWorker(null);

    await expect(getPushSubscription()).resolves.toBeNull();
  });

  it('reports an unavailable push service when reading the subscription fails', async () => {
    stubPushSupport();
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve({
          pushManager: {
            getSubscription: async () => {
              throw new DOMException('aborted', 'AbortError');
            },
          },
        }),
      },
    });

    await expect(getPushSubscription()).rejects.toMatchObject({
      code: 'push_service_unavailable',
    });
  });
});

describe('subscribeToPush', () => {
  it('requests permission, subscribes, and registers base64url keys', async () => {
    const requestPermission = stubPermissionRequest('granted');
    const { subscription } = makeSubscription();
    const pushManager = installServiceWorker(subscription);

    await expect(subscribeToPush(VAPID_KEY)).resolves.toBe(subscription);

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
    const options = pushManager.subscribe.mock.calls[0]?.[0] as
      | PushSubscriptionOptionsInit
      | undefined;
    expect(options?.userVisibleOnly).toBe(true);
    expect(options?.applicationServerKey).toBeInstanceOf(Uint8Array);

    expect(mocks.postPushSubscribe).toHaveBeenCalledWith({
      endpoint: ENDPOINT,
      keys: {
        p256dh: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
        auth: expect.stringMatching(/^[A-Za-z0-9_-]+$/),
      },
    });
  });

  it('does not subscribe when permission is denied', async () => {
    stubPermissionRequest('denied');
    const { subscription } = makeSubscription();
    const pushManager = installServiceWorker(subscription);

    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'permission_denied',
    });
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(mocks.postPushSubscribe).not.toHaveBeenCalled();
  });

  it('reports an unsupported browser', async () => {
    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'unsupported',
    });
  });

  it('reports a blocked browser subscription specifically', async () => {
    stubPushSupport('granted');
    installServiceWorker(null, async () => {
      throw new DOMException('blocked', 'NotAllowedError');
    });

    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'subscribe_blocked',
    });
    expect(mocks.postPushSubscribe).not.toHaveBeenCalled();
  });

  it('reports an unavailable push service specifically', async () => {
    stubPushSupport('granted');
    installServiceWorker(null, async () => {
      throw new DOMException('aborted', 'AbortError');
    });

    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'push_service_unavailable',
    });
  });

  it('drops a stale subscription and retries with the current key', async () => {
    stubPushSupport('granted');
    const { subscription, unsubscribe } = makeSubscription();
    let first = true;
    const pushManager = installServiceWorker(subscription, async () => {
      if (first) {
        first = false;
        throw new DOMException('stale', 'InvalidStateError');
      }
      return subscription;
    });

    await expect(subscribeToPush(VAPID_KEY)).resolves.toBe(subscription);
    expect(pushManager.getSubscription).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(2);
    expect(mocks.postPushSubscribe).toHaveBeenCalledTimes(1);
  });

  it('drops the local subscription when the server rejects it', async () => {
    stubPushSupport('granted');
    const { subscription, unsubscribe } = makeSubscription();
    installServiceWorker(subscription);
    mocks.postPushSubscribe.mockRejectedValueOnce(new Error('server down'));

    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'server_failed',
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('fails cleanly when the browser withholds the subscription keys', async () => {
    stubPushSupport('granted');
    const { subscription, unsubscribe } = makeSubscription({ auth: null });
    installServiceWorker(subscription);

    await expect(subscribeToPush(VAPID_KEY)).rejects.toMatchObject({
      code: 'subscribe_failed',
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(mocks.postPushSubscribe).not.toHaveBeenCalled();
  });
});

describe('unsubscribeFromPush', () => {
  it('deletes the server row and then the local subscription', async () => {
    stubPushSupport();
    const { subscription, unsubscribe } = makeSubscription();
    installServiceWorker(subscription);

    await expect(unsubscribeFromPush()).resolves.toBeUndefined();

    expect(mocks.deletePushSubscribe).toHaveBeenCalledWith({ endpoint: ENDPOINT });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('is quiet when this device has no subscription', async () => {
    stubPushSupport();
    installServiceWorker(null);

    await expect(unsubscribeFromPush()).resolves.toBeUndefined();
    expect(mocks.deletePushSubscribe).not.toHaveBeenCalled();
  });

  it('tolerates a subscription the server already removed', async () => {
    stubPushSupport();
    const { subscription, unsubscribe } = makeSubscription();
    installServiceWorker(subscription);
    mocks.deletePushSubscribe.mockRejectedValueOnce(
      new ApiClientError('api', 'not_found'),
    );

    await expect(unsubscribeFromPush()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('removes locally and reports a server failure', async () => {
    stubPushSupport();
    const { subscription, unsubscribe } = makeSubscription();
    installServiceWorker(subscription);
    mocks.deletePushSubscribe.mockRejectedValueOnce(
      new ApiClientError('network'),
    );

    await expect(unsubscribeFromPush()).rejects.toMatchObject({
      code: 'server_failed',
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
