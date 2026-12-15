// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Typed, validated configuration for the M10 CLIs.
 *
 * This mirrors the Worker's config rules where the scripts must not deploy a
 * half-configured instance: exact origin, base64 TOTP key, VAPID key shapes.
 * It intentionally runs before any Cloudflare command. Errors name keys only.
 */

import {
  base64ByteLength,
  base64UrlToBytes,
  isExactHttpOrigin,
} from './env.ts';
import { CliError } from './errors.ts';
import { isValidSecurityContact } from './security-txt.ts';

export interface SetupConfig {
  readonly instanceSlug: string;
  readonly serverName: string;
  readonly setupToken: string;
  readonly totpEncKey: string;
  readonly allowedOrigin: string;
  readonly allowSelfPasswordChange: boolean;
  readonly klipyApiKey: string | null;
  readonly vapidPublicKey: string | null;
  readonly vapidPrivateKey: string | null;
  readonly vapidSubject: string | null;
}

export interface DeployConfig {
  readonly instanceSlug: string;
  readonly allowedOrigin: string;
  /** Optional RFC 9116 contact; when absent no security.txt is written. */
  readonly securityContact: string | null;
}

export interface InstanceResourceNames {
  readonly workerName: string;
  readonly databaseName: string;
  readonly mediaBucket: string;
  readonly previewBucket: string;
  readonly pagesProject: string;
}

const ORIGIN_MESSAGE =
  'ALLOWED_ORIGIN must be an exact http(s) origin with no path, query, fragment, or trailing slash';
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** R2 bucket names are capped at 63 characters. */
const PREVIEW_SUFFIX = '-media-preview';
const MAX_SLUG_LENGTH = 63 - PREVIEW_SUFFIX.length;

export function resourceNames(slug: string): InstanceResourceNames {
  return {
    workerName: `${slug}-api`,
    databaseName: slug,
    mediaBucket: `${slug}-media`,
    previewBucket: `${slug}${PREVIEW_SUFFIX}`,
    pagesProject: slug,
  };
}

export function parseSetupConfig(
  env: Readonly<Record<string, string>>,
): SetupConfig {
  const read = reader(env);
  const missing = ['SETUP_TOKEN', 'TOTP_ENC_KEY', 'ALLOWED_ORIGIN'].filter(
    (key) => read(key) === undefined,
  );
  if (missing.length > 0) {
    throw new CliError(`Missing required .env values: ${missing.join(', ')}.`);
  }

  const setupToken = requiredString(read, 'SETUP_TOKEN');
  const totpEncKey = requiredString(read, 'TOTP_ENC_KEY');
  const allowedOrigin = requiredString(read, 'ALLOWED_ORIGIN');

  if (base64ByteLength(totpEncKey) !== 32) {
    throw new CliError('TOTP_ENC_KEY must be base64 of exactly 32 bytes');
  }

  if (!isExactHttpOrigin(allowedOrigin)) {
    throw new CliError(ORIGIN_MESSAGE);
  }

  const instanceSlug = validateSlug(read('INSTANCE_SLUG') ?? 'bothy');
  const serverName = read('SERVER_NAME') ?? 'Chat';
  if (serverName.trim() === '') {
    throw new CliError('SERVER_NAME must be a non-empty string when set');
  }

  const allowSelfPasswordChange = parseBoolean(read('ALLOW_SELF_PASSWORD_CHANGE'));

  const klipyApiKey = optionalString(read, 'KLIPY_API_KEY');
  const vapidPublicKey = optionalString(read, 'VAPID_PUBLIC_KEY');
  const vapidPrivateKey = optionalString(read, 'VAPID_PRIVATE_KEY');
  const vapidSubject = optionalString(read, 'VAPID_SUBJECT');

  if (vapidPublicKey !== null) {
    const bytes = base64UrlToBytes(vapidPublicKey.replace(/=+$/, ''));
    if (bytes === null || bytes.length !== 65 || bytes[0] !== 0x04) {
      throw new CliError(
        'VAPID_PUBLIC_KEY must be base64url of a 65-byte P-256 public key when set',
      );
    }
  }

  if (vapidPrivateKey !== null) {
    const bytes = base64UrlToBytes(vapidPrivateKey.replace(/=+$/, ''));
    if (bytes === null || bytes.length !== 32) {
      throw new CliError(
        'VAPID_PRIVATE_KEY must be base64url of a 32-byte P-256 private key when set',
      );
    }
  }

  if (
    vapidSubject !== null &&
    !vapidSubject.startsWith('mailto:') &&
    !vapidSubject.startsWith('https://')
  ) {
    throw new CliError('VAPID_SUBJECT must be a mailto: or https: URL when set');
  }

  return {
    instanceSlug,
    serverName,
    setupToken,
    totpEncKey,
    allowedOrigin,
    allowSelfPasswordChange,
    klipyApiKey,
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
  };
}

export function parseDeployConfig(
  env: Readonly<Record<string, string>>,
): DeployConfig {
  const read = reader(env);
  const slug = read('INSTANCE_SLUG');
  if (slug === undefined) {
    throw new CliError(
      'INSTANCE_SLUG is required in .env for deploy. Set it to the slug used by pnpm run setup.',
    );
  }

  const allowedOrigin = read('ALLOWED_ORIGIN');
  if (allowedOrigin === undefined) {
    throw new CliError('Missing required .env value: ALLOWED_ORIGIN.');
  }
  if (!isExactHttpOrigin(allowedOrigin)) {
    throw new CliError(ORIGIN_MESSAGE);
  }

  const securityContact = optionalString(read, 'SECURITY_CONTACT');
  if (securityContact !== null && !isValidSecurityContact(securityContact)) {
    throw new CliError('SECURITY_CONTACT must be a mailto: or https: URL when set');
  }

  return {
    instanceSlug: validateSlug(slug),
    allowedOrigin,
    securityContact,
  };
}

function reader(
  env: Readonly<Record<string, string>>,
): (key: string) => string | undefined {
  return (key: string) => {
    const value = env[key];
    if (value === undefined) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  };
}

function requiredString(
  read: (key: string) => string | undefined,
  key: string,
): string {
  const value = read(key);
  if (value === undefined) {
    throw new CliError(`Missing required .env value: ${key}.`);
  }
  return value;
}

function optionalString(
  read: (key: string) => string | undefined,
  key: string,
): string | null {
  const value = read(key);
  if (value === undefined) {
    return null;
  }
  return value;
}

function parseBoolean(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new CliError('ALLOW_SELF_PASSWORD_CHANGE must be "true" or "false"');
}

function validateSlug(slug: string): string {
  if (!SLUG_PATTERN.test(slug)) {
    throw new CliError(
      'INSTANCE_SLUG must use lowercase letters, digits, and hyphens, start with a letter or digit, and be at most 63 characters.',
    );
  }
  if (slug.length > MAX_SLUG_LENGTH) {
    throw new CliError(
      `INSTANCE_SLUG is too long: "${slug}-media-preview" would exceed the R2 63-character bucket limit. Use ${MAX_SLUG_LENGTH} characters or fewer.`,
    );
  }
  return slug;
}
