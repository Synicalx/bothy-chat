// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import { API_ERROR_CODES } from './api';
import type {
  ApiError,
  ApiErrorCode,
  ApiErrorResponse,
  HealthResponse,
  PublicConfig,
} from './api';
import { KEY_SUITE } from './config';

describe('API error codes', () => {
  it('lists every code from the contract exactly once', () => {
    expect(API_ERROR_CODES).toHaveLength(22);
    expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
  });

  it('includes representative codes', () => {
    expect(API_ERROR_CODES).toContain('invalid_credentials');
    expect(API_ERROR_CODES).toContain('key_rotation_required');
    expect(API_ERROR_CODES).toContain('rate_limited');
    expect(API_ERROR_CODES).toContain('setup_closed');
  });
});

describe('M1 API types', () => {
  it('health response is ok', () => {
    const health: HealthResponse = { ok: true };
    expect(health).toEqual({ ok: true });
  });

  it('public config carries branding and the fixed key suite', () => {
    const config: PublicConfig = {
      serverName: 'Chat',
      setupRequired: false,
      gifEnabled: false,
      pushEnabled: false,
      joinEnabled: false,
      selfPasswordChangeEnabled: false,
      keySuite: KEY_SUITE,
    };

    expect(config.keySuite).toBe('xwing-v1');
  });

  it('error response matches the documented envelope', () => {
    const code: ApiErrorCode = 'rate_limited';
    const error: ApiError = {
      code,
      message: 'Too many requests',
    };
    const response: ApiErrorResponse = { error };

    expect(response.error.code).toBe('rate_limited');
  });
});
