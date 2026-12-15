// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import {
  ARGON2_ITERATIONS,
  ARGON2_MEMORY_KIB,
  ARGON2_PARALLELISM,
  AUDIT_ENTRIES_DEFAULT,
  AUDIT_ENTRIES_MAX,
  AUDIT_RETENTION_DAYS,
  AUDIT_SEARCH_DEBOUNCE_MS,
  AUDIT_SEARCH_MAX_LENGTH,
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_NAME_MIN_LENGTH,
  CHANNEL_TOPIC_MAX_LENGTH,
  GIF_MAX_RESPONSE_BYTES,
  GIF_TIMEOUT_MS,
  IMAGE_MAX_EDGE_PX,
  IMAGE_QUALITY,
  INVITE_MAX_HOURS,
  INVITE_MIN_HOURS,
  INVITE_TTL_HOURS,
  KEY_SUITE,
  MAX_GIF_QUERY_LENGTH,
  MAX_JSON_BODY_BYTES,
  MAX_MESSAGE_CIPHERTEXT_BYTES,
  MAX_SEALS_PER_REQUEST,
  MAX_UPLOAD_BYTES,
  MEDIA_FRAMING_BYTES,
  MEDIA_RETENTION_BATCH_SIZE,
  MEDIA_RETENTION_DAYS,
  PAGE_SIZE,
  PASSWORD_MIN_LENGTH,
  PENDING_TOKEN_TTL_SECONDS,
  POLL_INTERVAL_HIDDEN_MS,
  POLL_INTERVAL_PENDING_KEY_MS,
  POLL_INTERVAL_VISIBLE_MS,
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_SUBSCRIPTIONS_MAX,
  RATE_LIMITS,
  RESET_TOKEN_TTL_HOURS,
  SESSION_TTL_DAYS,
  THUMB_MAX_EDGE_PX,
  THUMB_QUALITY,
  TOKEN_BYTES,
  TOTP_DIGITS,
  TOTP_STEP_SECONDS,
  TOTP_WINDOW_STEPS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from './config';

describe('build tunables', () => {
  it('locks the fixed values from the build plan', () => {
    expect(POLL_INTERVAL_VISIBLE_MS).toBe(5_000);
    expect(POLL_INTERVAL_HIDDEN_MS).toBe(30_000);
    expect(POLL_INTERVAL_PENDING_KEY_MS).toBe(10_000);
    expect(PAGE_SIZE).toBe(100);

    expect(MAX_UPLOAD_BYTES).toBe(10_485_760);
    expect(MEDIA_RETENTION_DAYS).toBe(90);
    expect(MEDIA_RETENTION_BATCH_SIZE).toBe(50);
    expect(THUMB_MAX_EDGE_PX).toBe(512);
    expect(THUMB_QUALITY).toBe(0.75);
    expect(IMAGE_MAX_EDGE_PX).toBe(2_048);
    expect(IMAGE_QUALITY).toBe(0.85);
    expect(MEDIA_FRAMING_BYTES).toBe(1_024);

    expect(ARGON2_MEMORY_KIB).toBe(65_536);
    expect(ARGON2_ITERATIONS).toBe(3);
    expect(ARGON2_PARALLELISM).toBe(1);
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(SESSION_TTL_DAYS).toBe(30);
    expect(PENDING_TOKEN_TTL_SECONDS).toBe(300);
    expect(TOKEN_BYTES).toBe(32);

    expect(TOTP_STEP_SECONDS).toBe(30);
    expect(TOTP_DIGITS).toBe(6);
    expect(TOTP_WINDOW_STEPS).toBe(1);

    expect(INVITE_TTL_HOURS).toBe(24);
    expect(INVITE_MIN_HOURS).toBe(1);
    expect(INVITE_MAX_HOURS).toBe(24);
    expect(RESET_TOKEN_TTL_HOURS).toBe(24);
    expect(AUDIT_RETENTION_DAYS).toBe(180);
    expect(AUDIT_ENTRIES_DEFAULT).toBe(100);
    expect(AUDIT_ENTRIES_MAX).toBe(200);
    expect(AUDIT_SEARCH_MAX_LENGTH).toBe(100);
    expect(AUDIT_SEARCH_DEBOUNCE_MS).toBe(400);

    expect(USERNAME_MIN_LENGTH).toBe(3);
    expect(USERNAME_MAX_LENGTH).toBe(32);
    expect(CHANNEL_NAME_MIN_LENGTH).toBe(1);
    expect(CHANNEL_NAME_MAX_LENGTH).toBe(32);
    expect(CHANNEL_TOPIC_MAX_LENGTH).toBe(200);
    expect(MAX_MESSAGE_CIPHERTEXT_BYTES).toBe(65_536);
    expect(MAX_JSON_BODY_BYTES).toBe(131_072);
    expect(MAX_SEALS_PER_REQUEST).toBe(64);
    expect(PUSH_ENDPOINT_MAX_LENGTH).toBe(2_048);
    expect(PUSH_SUBSCRIPTIONS_MAX).toBe(10);

    expect(MAX_GIF_QUERY_LENGTH).toBe(64);
    expect(GIF_TIMEOUT_MS).toBe(5_000);
    expect(GIF_MAX_RESPONSE_BYTES).toBe(1_048_576);

    expect(KEY_SUITE).toBe('xwing-v1');
  });
});

describe('rate limit policies', () => {
  const policies = Object.entries(RATE_LIMITS);

  it('defines one policy per API contract row', () => {
    expect(policies).toHaveLength(29);
  });

  it('uses only the documented backends', () => {
    for (const [, policy] of policies) {
      expect(['d1', 'local']).toContain(policy.backend);
    }
  });

  it('has positive limits, windows, and scopes', () => {
    for (const [, policy] of policies) {
      expect(policy.limit).toBeGreaterThan(0);
      expect(policy.windowMs).toBeGreaterThan(0);
      expect(policy.scope.length).toBeGreaterThan(0);
    }
  });

  it('uses unique scopes', () => {
    const scopes = policies.map(([, policy]) => policy.scope);
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it('matches the fixed values for representative policies', () => {
    expect(RATE_LIMITS.configHealth).toEqual({
      scope: 'config-health:ip',
      limit: 120,
      windowMs: 60_000,
      backend: 'local',
    });
    expect(RATE_LIMITS.saltIp).toEqual({
      scope: 'salt:ip',
      limit: 20,
      windowMs: 60_000,
      backend: 'd1',
    });
    expect(RATE_LIMITS.loginTotp).toEqual({
      scope: 'login-totp:pending-token',
      limit: 5,
      windowMs: 300_000,
      backend: 'd1',
    });
    expect(RATE_LIMITS.membersMutation).toEqual({
      scope: 'members-mutation:admin',
      limit: 60,
      windowMs: 3_600_000,
      backend: 'd1',
    });
    expect(RATE_LIMITS.keysRotate).toEqual({
      scope: 'keys-rotate:account',
      limit: 10,
      windowMs: 3_600_000,
      backend: 'd1',
    });
    expect(RATE_LIMITS.sync).toEqual({
      scope: 'sync:account',
      limit: 100,
      windowMs: 60_000,
      backend: 'local',
    });
    expect(RATE_LIMITS.mediaDownload).toEqual({
      scope: 'media-download:account',
      limit: 300,
      windowMs: 60_000,
      backend: 'local',
    });
    expect(RATE_LIMITS.pushSubscribe).toEqual({
      scope: 'push-subscribe:account',
      limit: 10,
      windowMs: 3_600_000,
      backend: 'd1',
    });
  });
});
