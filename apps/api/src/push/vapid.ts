// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { PUSH_SEND_TIMEOUT_MS, VAPID_TOKEN_TTL_SECONDS } from '@bothy/shared/config';

import type { AppConfig } from '../config';
import { base64UrlToBytes, bytesToBase64Url, utf8 } from '../crypto';
import { deletePushSubscription } from '../db';
import type { PushSubscriptionRow } from '../db';

/**
 * VAPID delivery for the empty-payload Web Push path.
 *
 * The JWT is ES256 (P-256 ECDSA with SHA-256) and is signed with WebCrypto, so
 * no signing dependency is needed. Push requests never carry a body: there is
 * no AES-GCM use and no message content leaves the encrypted message envelope.
 */

/** An uncompressed P-256 public point: 0x04 || x || y. */
export const P256_PUBLIC_KEY_BYTES = 65;
/** A P-256 private scalar. */
export const P256_PRIVATE_KEY_BYTES = 32;

const BASE64URL_WITH_OPTIONAL_PADDING = /^[A-Za-z0-9_-]+={0,2}$/;
const DEFAULT_PUSH_TTL_SECONDS = 86_400;

export interface VapidSigner {
  /** Normalized, unpadded base64url public key for the `k=` parameter. */
  readonly publicKey: string;
  readonly subject: string;
  readonly privateKey: CryptoKey;
}

export type PushDeliveryResult = 'sent' | 'gone' | 'failed';

function decodeBase64Url(value: string): Uint8Array | null {
  if (!BASE64URL_WITH_OPTIONAL_PADDING.test(value)) {
    return null;
  }
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length === 0) {
    return null;
  }
  return base64UrlToBytes(unpadded);
}

function encodeJson(value: unknown): string {
  return bytesToBase64Url(utf8(JSON.stringify(value)));
}

/**
 * Validate the configured key pair and import the private key once per message
 * batch. `null` means push is disabled or the configured keys are malformed; no
 * key material is logged or returned.
 */
export async function createVapidSigner(config: AppConfig): Promise<VapidSigner | null> {
  if (config.vapidPublicKey === null || config.vapidPrivateKey === null) {
    return null;
  }

  const publicBytes = decodeBase64Url(config.vapidPublicKey);
  const privateBytes = decodeBase64Url(config.vapidPrivateKey);
  if (publicBytes === null || privateBytes === null) {
    return null;
  }
  if (
    publicBytes.length !== P256_PUBLIC_KEY_BYTES ||
    publicBytes[0] !== 0x04 ||
    privateBytes.length !== P256_PRIVATE_KEY_BYTES
  ) {
    return null;
  }

  const x = publicBytes.subarray(1, 33);
  const y = publicBytes.subarray(33, P256_PUBLIC_KEY_BYTES);
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToBase64Url(x),
    y: bytesToBase64Url(y),
    d: bytesToBase64Url(privateBytes),
  };

  try {
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    return {
      publicKey: bytesToBase64Url(publicBytes),
      subject: config.vapidSubject,
      privateKey,
    };
  } catch {
    return null;
  }
}

/** Build a VAPID JWT for one push endpoint origin. */
export async function buildVapidJwt(
  signer: VapidSigner,
  endpoint: string,
  now: Date,
): Promise<string> {
  const header = encodeJson({ typ: 'JWT', alg: 'ES256' });
  const payload = encodeJson({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1_000) + VAPID_TOKEN_TTL_SECONDS,
    sub: signer.subject,
  });
  const signingInput = `${header}.${payload}`;

  // WebCrypto ECDSA returns the raw r || s pair, which is exactly the ES256
  // JWT signature encoding. No DER conversion is involved.
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signer.privateKey,
      utf8(signingInput),
    ),
  );

  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

/**
 * Send one empty Web Push request. A 404/410 means the browser dropped the
 * subscription and its row is removed; every other failure is ignored so a
 * single unreachable device never fails the message or the rest of the fan-out.
 */
export async function sendPush(
  db: D1Database,
  signer: VapidSigner,
  subscription: PushSubscriptionRow,
  now: Date,
): Promise<PushDeliveryResult> {
  let jwt: string;
  try {
    jwt = await buildVapidJwt(signer, subscription.endpoint, now);
  } catch {
    return 'failed';
  }

  try {
    const response = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${signer.publicKey}`,
        TTL: String(DEFAULT_PUSH_TTL_SECONDS),
        Urgency: 'normal',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(PUSH_SEND_TIMEOUT_MS),
    });

    if (response.status === 404 || response.status === 410) {
      await deletePushSubscription(db, subscription.id);
      return 'gone';
    }
    return response.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}
