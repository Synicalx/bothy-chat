// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Build-time tunables shared by the web app and the API Worker.
 *
 * These values are identical for every deployment. Per-instance configuration
 * (server name, secrets, allowed origin) comes from env, never from this file.
 *
 * These are the project's fixed build tunables, content limits, and rate-limit
 * policies. Do not hardcode these numbers anywhere else.
 */

/* -------------------------------------------------------------------------- */
/* Polling and paging                                                         */
/* -------------------------------------------------------------------------- */

export const POLL_INTERVAL_VISIBLE_MS = 5_000;
export const POLL_INTERVAL_HIDDEN_MS = 30_000;
export const POLL_INTERVAL_PENDING_KEY_MS = 10_000;
/** How long the waiting screen stays quiet before asking the user to nudge a member. */
export const WAITING_ASK_MEMBER_MS = 60_000;
export const PAGE_SIZE = 100;

/* -------------------------------------------------------------------------- */
/* Uploads, media, and image processing                                       */
/* -------------------------------------------------------------------------- */

export const MAX_UPLOAD_BYTES = 10_485_760;
export const MEDIA_RETENTION_DAYS = 90;
export const MEDIA_RETENTION_BATCH_SIZE = 50;
export const THUMB_MAX_EDGE_PX = 512;
export const THUMB_QUALITY = 0.75;
export const IMAGE_MAX_EDGE_PX = 2_048;
export const IMAGE_QUALITY = 0.85;
export const MEDIA_FRAMING_BYTES = 1_024;

/* -------------------------------------------------------------------------- */
/* Messaging and outbox                                                       */
/* -------------------------------------------------------------------------- */

/** First retry delay after a failed send; doubles each attempt. */
export const OUTBOX_RETRY_BASE_MS = 1_000;
/** Retry delay cap. */
export const OUTBOX_RETRY_MAX_MS = 60_000;
/** Consecutive messages from one sender inside this window form a group. */
export const SENDER_GROUP_WINDOW_MS = 5 * 60_000;

/* -------------------------------------------------------------------------- */
/* Password hashing and auth                                                  */
/* -------------------------------------------------------------------------- */

export const ARGON2_MEMORY_KIB = 65_536;
export const ARGON2_ITERATIONS = 3;
export const ARGON2_PARALLELISM = 1;
export const PASSWORD_MIN_LENGTH = 12;
export const SESSION_TTL_DAYS = 30;
export const PENDING_TOKEN_TTL_SECONDS = 300;
export const TOKEN_BYTES = 32;

/* -------------------------------------------------------------------------- */
/* TOTP                                                                       */
/* -------------------------------------------------------------------------- */

/** RFC 6238 time step. */
export const TOTP_STEP_SECONDS = 30;
/** Number of digits in a TOTP code. */
export const TOTP_DIGITS = 6;
/** Steps accepted on either side of the current step. */
export const TOTP_WINDOW_STEPS = 1;

/* -------------------------------------------------------------------------- */
/* Invites, resets, and audit retention                                       */
/* -------------------------------------------------------------------------- */

export const INVITE_TTL_HOURS = 24;
export const INVITE_MIN_HOURS = 1;
export const INVITE_MAX_HOURS = 24;
export const RESET_TOKEN_TTL_HOURS = 24;
export const AUDIT_RETENTION_DAYS = 180;
export const AUDIT_ENTRIES_DEFAULT = 100;
export const AUDIT_ENTRIES_MAX = 200;
export const AUDIT_SEARCH_MAX_LENGTH = 100;
export const AUDIT_SEARCH_DEBOUNCE_MS = 400;

/* -------------------------------------------------------------------------- */
/* Security headers                                                           */
/* -------------------------------------------------------------------------- */

/** One year. Applies to the API Worker and the Pages static app shell. */
export const HSTS_MAX_AGE_SECONDS = 31_536_000;

/* -------------------------------------------------------------------------- */
/* Content and request limits                                                 */
/* -------------------------------------------------------------------------- */

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;
export const CHANNEL_NAME_MIN_LENGTH = 1;
export const CHANNEL_NAME_MAX_LENGTH = 32;
export const CHANNEL_TOPIC_MAX_LENGTH = 200;
export const MAX_MESSAGE_CIPHERTEXT_BYTES = 65_536;
export const MAX_JSON_BODY_BYTES = 131_072;
export const MAX_SEALS_PER_REQUEST = 64;
export const PUSH_ENDPOINT_MAX_LENGTH = 2_048;
export const PUSH_SUBSCRIPTIONS_MAX = 10;
/**
 * Free-plan Workers allow 50 subrequests per invocation. Leave headroom for the
 * message's own D1 reads/writes and cap push fan-out below that ceiling.
 */
export const PUSH_FANOUT_MAX = 40;
export const PUSH_SEND_TIMEOUT_MS = 5_000;
/** The service worker abandons its optional server-name lookup after this. */
export const PUSH_CONFIG_LOOKUP_TIMEOUT_MS = 2_000;
/** VAPID JWT lifetime. Keep well under the 24 hour maximum. */
export const VAPID_TOKEN_TTL_SECONDS = 12 * 60 * 60;

/* -------------------------------------------------------------------------- */
/* GIF provider                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The GIF picker is client-direct: the browser searches and loads media from
 * the provider. The API key is therefore public and is delivered through
 * `/api/config`; it is not a server-side secret. This is a deliberate privacy
 * exception to the encrypted-upload path in M6.
 */
export const GIF_PROVIDER = 'klipy' as const;
export type GifProvider = typeof GIF_PROVIDER;

export const GIF_API_HOST = 'api.klipy.com';
export const GIF_MEDIA_HOSTS = [
  'static.klipy.com',
  'static1.klipy.com',
  'static2.klipy.com',
] as const;
export const GIF_PROVIDER_DISPLAY_NAME = 'KLIPY';
export const GIF_SEARCH_PLACEHOLDER = 'Search KLIPY';
export const GIF_ATTRIBUTION = 'Powered by KLIPY';

export const MAX_GIF_QUERY_LENGTH = 64;
export const GIF_RESULT_LIMIT = 24;
export const GIF_SEARCH_DEBOUNCE_MS = 300;
export const GIF_TIMEOUT_MS = 5_000;
export const GIF_MAX_RESPONSE_BYTES = 1_048_576;
/** API-side content filter level, applied before results reach the client. */
export const GIF_CONTENT_FILTER = 'high' as const;

/* -------------------------------------------------------------------------- */
/* Crypto suite                                                               */
/* -------------------------------------------------------------------------- */

export const KEY_SUITE = 'xwing-v1' as const;
export type KeySuite = typeof KEY_SUITE;

/* -------------------------------------------------------------------------- */
/* Rate limits                                                                */
/* -------------------------------------------------------------------------- */

/** Rate-limit buckets older than this are removed by the retention cron. */
export const RATE_LIMIT_RETENTION_DAYS = 1;

export type RateLimitBackend = 'd1' | 'local';

export interface RateLimitPolicy {
  /** Stable bucket namespace used by the rate_limits table and local buckets. */
  readonly scope: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly backend: RateLimitBackend;
}

const MINUTE_MS = 60_000;
const QUARTER_HOUR_MS = 15 * MINUTE_MS;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * One policy per rate-limited route and subject.
 *
 * The scope string encodes both the route group and the limiting subject
 * (`ip`, `username`, `account`, `admin`, or `pending-token`). Routes pass the
 * subject value to the rate-limit middleware; they never invent numbers.
 */
export const RATE_LIMITS = {
  configHealth: {
    scope: 'config-health:ip',
    limit: 120,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  saltIp: {
    scope: 'salt:ip',
    limit: 20,
    windowMs: MINUTE_MS,
    backend: 'd1',
  },
  saltUsername: {
    scope: 'salt:username',
    limit: 10,
    windowMs: MINUTE_MS,
    backend: 'd1',
  },
  setup: {
    scope: 'setup:ip',
    limit: 5,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  register: {
    scope: 'register:ip',
    limit: 10,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  inviteValidate: {
    scope: 'invite-validate:ip',
    limit: 20,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  loginPasswordIp: {
    scope: 'login-password:ip',
    limit: 10,
    windowMs: QUARTER_HOUR_MS,
    backend: 'd1',
  },
  loginPasswordUsername: {
    scope: 'login-password:username',
    limit: 5,
    windowMs: QUARTER_HOUR_MS,
    backend: 'd1',
  },
  loginTotp: {
    scope: 'login-totp:pending-token',
    limit: 5,
    // A pending token lives for PENDING_TOKEN_TTL_SECONDS; the attempt budget
    // is consumed within that lifetime.
    windowMs: PENDING_TOKEN_TTL_SECONDS * 1_000,
    backend: 'd1',
  },
  session: {
    scope: 'session:account',
    limit: 120,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  logout: {
    scope: 'logout:account',
    limit: 10,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  accountPassword: {
    scope: 'account-password:account',
    limit: 5,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  accountAvatar: {
    scope: 'account-avatar:account',
    limit: 20,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  membersList: {
    scope: 'members-list:account',
    limit: 60,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  membersMutation: {
    scope: 'members-mutation:admin',
    limit: 60,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  stepUpTotp: {
    scope: 'step-up-totp:admin',
    limit: 5,
    windowMs: QUARTER_HOUR_MS,
    backend: 'd1',
  },
  auditRead: {
    scope: 'audit-read:admin',
    limit: 60,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  invites: {
    scope: 'invites:admin',
    limit: 60,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  channelsList: {
    scope: 'channels-list:account',
    limit: 60,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  channelsMutation: {
    scope: 'channels-mutation:admin',
    limit: 60,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  keysRead: {
    scope: 'keys-read:account',
    limit: 120,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  keysGrant: {
    scope: 'keys-grant:account',
    limit: 120,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  keysRotate: {
    scope: 'keys-rotate:account',
    limit: 10,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  reset: {
    scope: 'reset:ip',
    limit: 10,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  messagesSend: {
    scope: 'messages-send:account',
    limit: 60,
    windowMs: MINUTE_MS,
    backend: 'd1',
  },
  sync: {
    scope: 'sync:account',
    limit: 100,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  mediaUpload: {
    scope: 'media-upload:account',
    limit: 20,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
  mediaDownload: {
    scope: 'media-download:account',
    limit: 300,
    windowMs: MINUTE_MS,
    backend: 'local',
  },
  pushSubscribe: {
    scope: 'push-subscribe:account',
    limit: 10,
    windowMs: HOUR_MS,
    backend: 'd1',
  },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitName = keyof typeof RATE_LIMITS;
