// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { z } from 'zod';

import { base64UrlToBytes } from './crypto';

/**
 * Runtime configuration for the M2 Worker.
 *
 * This is the only module that reads raw environment values. Everything else
 * receives the parsed `AppConfig` object, so no route ever touches `env.X`
 * directly. Parsing happens once per supplied environment object and is cached
 * for the lifetime of that object (normally one Worker isolate).
 */

const REQUIRED_KEYS = ['SETUP_TOKEN', 'TOTP_ENC_KEY', 'ALLOWED_ORIGIN'] as const;

const ORIGIN_MESSAGE =
  'ALLOWED_ORIGIN must be an exact http(s) origin with no path, query, fragment, or trailing slash';
const BOOLEAN_MESSAGE = 'ALLOW_SELF_PASSWORD_CHANGE must be "true" or "false"';

const KEY_MESSAGES: Readonly<Record<string, string>> = {
  SETUP_TOKEN: 'SETUP_TOKEN must be a non-empty string',
  TOTP_ENC_KEY: 'TOTP_ENC_KEY must be base64 of exactly 32 bytes',
  ALLOWED_ORIGIN: ORIGIN_MESSAGE,
  SERVER_NAME: 'SERVER_NAME must be a non-empty string when set',
  INSTANCE_SLUG: 'INSTANCE_SLUG must be a non-empty string when set',
  ALLOW_SELF_PASSWORD_CHANGE: BOOLEAN_MESSAGE,
  KLIPY_API_KEY: 'KLIPY_API_KEY must be a non-empty string when set',
  VAPID_PUBLIC_KEY: 'VAPID_PUBLIC_KEY must be base64url of a 65-byte P-256 public key when set',
  VAPID_PRIVATE_KEY: 'VAPID_PRIVATE_KEY must be base64url of a 32-byte P-256 private key when set',
  VAPID_SUBJECT: 'VAPID_SUBJECT must be a mailto: or https: URL when set',
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Values supplied by the Worker environment. Wrangler generates `Env` from
 * `wrangler.example.toml`; secrets are not part of that file, so they are
 * added here as an optional narrow type rather than redeclaring bindings.
 */
interface SecretBindings {
  readonly SETUP_TOKEN?: string;
  readonly TOTP_ENC_KEY?: string;
  readonly KLIPY_API_KEY?: string;
  readonly VAPID_PUBLIC_KEY?: string;
  readonly VAPID_PRIVATE_KEY?: string;
  readonly VAPID_SUBJECT?: string;
}

export type RawEnv = Env & SecretBindings;

export interface AppConfig {
  readonly serverName: string;
  readonly instanceSlug: string;
  readonly setupToken: string;
  readonly totpEncKey: string;
  readonly allowedOrigin: string;
  readonly allowSelfPasswordChange: boolean;
  readonly klipyApiKey: string | null;
  readonly vapidPublicKey: string | null;
  readonly vapidPrivateKey: string | null;
  readonly vapidSubject: string;
  readonly gifEnabled: boolean;
  readonly pushEnabled: boolean;
}

const requiredString = z.string().trim().min(1);

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Standard base64 with correct length and padding. `atob` is lenient, so the
 * shape is checked first. Returns the decoded byte length, or null.
 */
function base64ByteLength(value: string): number | null {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    return null;
  }
  try {
    return atob(value).length;
  } catch {
    return null;
  }
}

const totpEncKey = requiredString.refine(
  (value) => base64ByteLength(value) === 32,
  { message: KEY_MESSAGES.TOTP_ENC_KEY },
);

const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === undefined || value === '' ? undefined : value));

const booleanValue = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .refine(
    (value) => value === undefined || value === '' || value === 'true' || value === 'false',
    { message: BOOLEAN_MESSAGE },
  )
  .transform((value) => value === 'true');

const vapidSubjectValue = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => value.startsWith('mailto:') || value.startsWith('https://'),
    { message: KEY_MESSAGES.VAPID_SUBJECT },
  );

function decodeBase64Url(value: string): Uint8Array | null {
  return base64UrlToBytes(value.replace(/=+$/, ''));
}

function isValidVapidPublicKey(value: string): boolean {
  const bytes = decodeBase64Url(value);
  return bytes !== null && bytes.length === 65 && bytes[0] === 0x04;
}

function isValidVapidPrivateKey(value: string): boolean {
  const bytes = decodeBase64Url(value);
  return bytes !== null && bytes.length === 32;
}

const envSchema = z.object({
  SETUP_TOKEN: requiredString,
  TOTP_ENC_KEY: totpEncKey,
  ALLOWED_ORIGIN: z.string().trim().min(1).refine(isExactHttpOrigin, { message: ORIGIN_MESSAGE }),
  SERVER_NAME: optionalString,
  INSTANCE_SLUG: optionalString,
  ALLOW_SELF_PASSWORD_CHANGE: booleanValue,
  KLIPY_API_KEY: optionalString,
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  VAPID_SUBJECT: optionalString,
});

/**
 * An allowed origin is exactly an http(s) origin: no path, query, fragment,
 * credentials, or trailing slash. `URL.origin` normalizes all of those away,
 * so comparing it to the input is a compact exactness check.
 */
export function isExactHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

function describeConfigError(error: z.ZodError): string {
  const firstIssue = error.issues[0];
  if (firstIssue !== undefined) {
    const key = firstIssue.path[0];
    if (typeof key === 'string') {
      const message = KEY_MESSAGES[key];
      if (message !== undefined) {
        return message;
      }
    }
  }
  return 'Invalid configuration';
}

export function parseConfig(source: object): AppConfig {
  // Worker env objects are plain records of string values. Reading through a
  // record view keeps the public signature usable by both `RawEnv` and tests
  // without widening `Env` or scattering `env.X` reads through route code.
  const values = source as Readonly<Record<string, unknown>>;

  const missing = REQUIRED_KEYS.filter((key) => {
    const value = values[key];
    return typeof value !== 'string' || value.trim() === '';
  });

  if (missing.length > 0) {
    // Name the missing keys, never their values.
    throw new ConfigError(`Missing required configuration: ${missing.join(', ')}`);
  }

  const parsed = envSchema.safeParse(values);
  if (!parsed.success) {
    throw new ConfigError(describeConfigError(parsed.error));
  }

  const data = parsed.data;
  const klipyApiKey = data.KLIPY_API_KEY ?? null;
  const vapidPublicKey = data.VAPID_PUBLIC_KEY ?? null;
  const vapidPrivateKey = data.VAPID_PRIVATE_KEY ?? null;

  if (vapidPublicKey !== null && !isValidVapidPublicKey(vapidPublicKey)) {
    throw new ConfigError(KEY_MESSAGES.VAPID_PUBLIC_KEY ?? 'Invalid VAPID_PUBLIC_KEY');
  }
  if (vapidPrivateKey !== null && !isValidVapidPrivateKey(vapidPrivateKey)) {
    throw new ConfigError(KEY_MESSAGES.VAPID_PRIVATE_KEY ?? 'Invalid VAPID_PRIVATE_KEY');
  }
  if (
    data.VAPID_SUBJECT !== undefined &&
    !vapidSubjectValue.safeParse(data.VAPID_SUBJECT).success
  ) {
    throw new ConfigError(KEY_MESSAGES.VAPID_SUBJECT ?? 'Invalid VAPID_SUBJECT');
  }

  const vapidSubject =
    data.VAPID_SUBJECT ?? `mailto:admin@${new URL(data.ALLOWED_ORIGIN).hostname}`;

  return {
    serverName: data.SERVER_NAME ?? 'Chat',
    instanceSlug: data.INSTANCE_SLUG ?? 'bothy',
    setupToken: data.SETUP_TOKEN,
    totpEncKey: data.TOTP_ENC_KEY,
    allowedOrigin: data.ALLOWED_ORIGIN,
    allowSelfPasswordChange: data.ALLOW_SELF_PASSWORD_CHANGE,
    klipyApiKey,
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
    gifEnabled: klipyApiKey !== null,
    pushEnabled: vapidPublicKey !== null && vapidPrivateKey !== null,
  };
}

const configCache = new WeakMap<object, AppConfig>();

/**
 * Parse once per environment object. Workers may create a fresh env object per
 * request, so this mainly avoids duplicate parsing within one request; it never
 * stores request-scoped data in module state.
 */
export function getConfig(env: RawEnv): AppConfig {
  const cached = configCache.get(env);
  if (cached !== undefined) {
    return cached;
  }

  const config = parseConfig(env);
  configCache.set(env, config);
  return config;
}
