// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { KEY_SUITE } from '@bothy/shared/config';
import { env as testEnv } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  getConfig,
  isExactHttpOrigin,
  parseConfig,
  type RawEnv,
} from '../src/config';

const BASE = {
  DB: testEnv.DB,
  MEDIA: testEnv.MEDIA,
  SERVER_NAME: 'Chat',
  INSTANCE_SLUG: 'bothy',
  ALLOW_SELF_PASSWORD_CHANGE: 'false',
  ALLOWED_ORIGIN: 'https://chat.example.com',
  SETUP_TOKEN: 'test-only-setup-token',
  TOTP_ENC_KEY: 'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcyE=',
} as const;

/** Test-only P-256 key pair; not a real deployment secret. */
const TEST_VAPID_PUBLIC_KEY =
  'BHpz8JptRb3FsAYq92X0sxzkKGnCVi2K4rGlHgTCL49YdSTizBPehZg3WZre8KJlt5WrL1jO-KVD0oUDVZ0g678';
const TEST_VAPID_PRIVATE_KEY = 'iF2pY3ScztnfwGswROfBLm3cZBbumIQ6BAYbq1V9cDw';

function configErrorMessage(source: object): string {
  try {
    parseConfig(source);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('Expected parseConfig to throw');
}

describe('parseConfig', () => {
  it('applies M1 defaults', () => {
    const config = parseConfig({
      SETUP_TOKEN: 'setup',
      TOTP_ENC_KEY: 'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcyE=',
      ALLOWED_ORIGIN: 'https://chat.example.com',
    });

    expect(config).toMatchObject({
      serverName: 'Chat',
      instanceSlug: 'bothy',
      allowedOrigin: 'https://chat.example.com',
      allowSelfPasswordChange: false,
      klipyApiKey: null,
      vapidPublicKey: null,
      vapidPrivateKey: null,
      gifEnabled: false,
      pushEnabled: false,
    });
  });

  it('reads branding and capability values without exposing secrets', () => {
    const config = parseConfig({
      ...BASE,
      SERVER_NAME: 'The Bothy',
      INSTANCE_SLUG: 'example-instance',
      ALLOW_SELF_PASSWORD_CHANGE: 'true',
      KLIPY_API_KEY: 'klipy-client-key',
      VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
    });

    expect(config.serverName).toBe('The Bothy');
    expect(config.instanceSlug).toBe('example-instance');
    expect(config.allowSelfPasswordChange).toBe(true);
    expect(config.gifEnabled).toBe(true);
    expect(config.pushEnabled).toBe(true);
    expect(config.klipyApiKey).toBe('klipy-client-key');
    expect(config.vapidPublicKey).toBe(TEST_VAPID_PUBLIC_KEY);
    expect(config.vapidPrivateKey).toBe(TEST_VAPID_PRIVATE_KEY);
  });

  it('rejects malformed VAPID keys without echoing them', () => {
    const publicMessage = configErrorMessage({
      ...BASE,
      VAPID_PUBLIC_KEY: 'not-a-p256-public-key',
      VAPID_PRIVATE_KEY: TEST_VAPID_PRIVATE_KEY,
    });
    expect(publicMessage).toContain('VAPID_PUBLIC_KEY');
    expect(publicMessage).not.toContain('not-a-p256-public-key');

    const privateMessage = configErrorMessage({
      ...BASE,
      VAPID_PUBLIC_KEY: TEST_VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: 'not-a-p256-private-key',
    });
    expect(privateMessage).toContain('VAPID_PRIVATE_KEY');
    expect(privateMessage).not.toContain('not-a-p256-private-key');
  });

  it('parses booleans explicitly', () => {
    expect(parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: 'true' }).allowSelfPasswordChange).toBe(
      true,
    );
    expect(parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: 'TRUE' }).allowSelfPasswordChange).toBe(
      true,
    );
    expect(
      parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: 'false' }).allowSelfPasswordChange,
    ).toBe(false);
    expect(
      parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: 'False' }).allowSelfPasswordChange,
    ).toBe(false);
    expect(parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: '' }).allowSelfPasswordChange).toBe(
      false,
    );

    expect(
      parseConfig({ ...BASE, ALLOW_SELF_PASSWORD_CHANGE: undefined }).allowSelfPasswordChange,
    ).toBe(false);
  });

  it('rejects non-boolean values without echoing them', () => {
    const message = configErrorMessage({
      ...BASE,
      ALLOW_SELF_PASSWORD_CHANGE: 'yes-please',
    });

    expect(message).toContain('ALLOW_SELF_PASSWORD_CHANGE');
    expect(message).not.toContain('yes-please');
  });

  it('fails loudly when each required value is missing', () => {
    for (const key of ['SETUP_TOKEN', 'TOTP_ENC_KEY', 'ALLOWED_ORIGIN'] as const) {
      const message = configErrorMessage({ ...BASE, [key]: undefined });
      expect(message).toContain(key);
    }
  });

  it('fails loudly when a required value is empty or whitespace', () => {
    for (const key of ['SETUP_TOKEN', 'TOTP_ENC_KEY', 'ALLOWED_ORIGIN'] as const) {
      for (const value of ['', '   ']) {
        const message = configErrorMessage({ ...BASE, [key]: value });
        expect(message).toContain(key);
      }
    }
  });

  it('names every missing required value', () => {
    const message = configErrorMessage({
      ...BASE,
      SETUP_TOKEN: undefined,
      TOTP_ENC_KEY: undefined,
    });

    expect(message).toContain('SETUP_TOKEN');
    expect(message).toContain('TOTP_ENC_KEY');
  });

  it('requires TOTP_ENC_KEY to be base64 of exactly 32 bytes', () => {
    const invalid = [
      'not-base64!',
      'dG9vLXNob3J0', // "too-short", 9 bytes
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', // 36 bytes
      'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcw', // missing padding
      'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlc_', // url-safe
    ];

    for (const value of invalid) {
      const message = configErrorMessage({ ...BASE, TOTP_ENC_KEY: value });
      expect(message).toContain('TOTP_ENC_KEY');
      expect(message).not.toContain(value);
    }

    expect(parseConfig({ ...BASE, TOTP_ENC_KEY: BASE.TOTP_ENC_KEY }).totpEncKey).toBe(
      BASE.TOTP_ENC_KEY,
    );
  });

  it('accepts exact http(s) origins', () => {
    const origins = [
      'https://chat.example.com',
      'http://localhost:8787',
      'https://chat.example.com:8443',
      'http://127.0.0.1:8787',
    ];

    for (const origin of origins) {
      expect(parseConfig({ ...BASE, ALLOWED_ORIGIN: origin }).allowedOrigin).toBe(origin);
      expect(isExactHttpOrigin(origin)).toBe(true);
    }
  });

  it('rejects origins with paths, queries, fragments, credentials, or a trailing slash', () => {
    const origins = [
      'https://chat.example.com/',
      'https://chat.example.com/path',
      'https://chat.example.com?query=1',
      'https://chat.example.com#fragment',
      'https://user:pass@chat.example.com',
      'ftp://chat.example.com',
      'chat.example.com',
    ];

    for (const origin of origins) {
      const message = configErrorMessage({ ...BASE, ALLOWED_ORIGIN: origin });
      expect(message).toContain('ALLOWED_ORIGIN');
      expect(message).not.toContain(origin);
      expect(isExactHttpOrigin(origin)).toBe(false);
    }
  });

  it('treats blank optional values as absent', () => {
    const config = parseConfig({
      ...BASE,
      SERVER_NAME: '   ',
      INSTANCE_SLUG: '',
      KLIPY_API_KEY: '',
      VAPID_PUBLIC_KEY: '   ',
      VAPID_PRIVATE_KEY: '',
    });

    expect(config.serverName).toBe('Chat');
    expect(config.instanceSlug).toBe('bothy');
    expect(config.gifEnabled).toBe(false);
    expect(config.pushEnabled).toBe(false);
    expect(config.klipyApiKey).toBeNull();
    expect(config.vapidPublicKey).toBeNull();
    expect(config.vapidPrivateKey).toBeNull();
  });

  it('rejects non-string optional values without echoing them', () => {
    const message = configErrorMessage({ ...BASE, SERVER_NAME: 123 });
    expect(message).toContain('SERVER_NAME');
    expect(message).not.toContain('123');
  });

  it('uses the fixed shared key suite', () => {
    expect(parseConfig(BASE).gifEnabled).toBe(false);
    expect(KEY_SUITE).toBe('xwing-v1');
  });
});

describe('getConfig', () => {
  it('parses once per environment object', () => {
    const env: RawEnv = { ...BASE };
    const first = getConfig(env);
    const second = getConfig(env);

    expect(second).toBe(first);

    const otherEnv: RawEnv = { ...BASE };
    expect(getConfig(otherEnv)).not.toBe(first);
  });

  it('surfaces the safe configuration error', () => {
    const env: RawEnv = { ...BASE, SETUP_TOKEN: undefined };

    expect(() => getConfig(env)).toThrowError(/SETUP_TOKEN/);
  });
});
