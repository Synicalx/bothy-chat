// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';
import { fetchPublicConfig } from './config';
import { ApiClientError } from './transport';

const validConfig: PublicConfig = {
  serverName: 'Example Chat',
  setupRequired: true,
  joinEnabled: false,
  gifEnabled: false,
  pushEnabled: false,
  selfPasswordChangeEnabled: false,
  keySuite: KEY_SUITE,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchPublicConfig', () => {
  it('returns a valid public configuration', async () => {
    fetchMock.mockResolvedValue(jsonResponse(validConfig));

    await expect(fetchPublicConfig()).resolves.toEqual(validConfig);
  });

  it('accepts joinEnabled while an invite is active', async () => {
    const enabled: PublicConfig = { ...validConfig, joinEnabled: true };
    fetchMock.mockResolvedValue(jsonResponse(enabled));

    await expect(fetchPublicConfig()).resolves.toEqual(enabled);
  });

  it('rejects a configuration without joinEnabled', async () => {
    const missing: Record<string, unknown> = { ...validConfig };
    delete missing.joinEnabled;
    fetchMock.mockResolvedValue(jsonResponse(missing));

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects unknown fields', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...validConfig, unexpected: true }));

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects an unsupported key suite', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...validConfig, keySuite: 'xwing-v2' }),
    );

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects inconsistent push capability fields', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...validConfig, pushEnabled: true }),
    );

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('accepts the client-direct GIF fields when enabled', async () => {
    const enabled: PublicConfig = {
      ...validConfig,
      gifEnabled: true,
      gifProvider: 'klipy',
      gifClientKey: 'klipy-client-key',
    };
    fetchMock.mockResolvedValue(jsonResponse(enabled));

    await expect(fetchPublicConfig()).resolves.toEqual(enabled);
  });

  it('rejects an enabled GIF picker without provider fields', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...validConfig, gifEnabled: true }),
    );

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects GIF provider fields while the picker is disabled', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...validConfig,
        gifProvider: 'klipy',
        gifClientKey: 'klipy-client-key',
      }),
    );

    await expect(fetchPublicConfig()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('keeps the API error message out of the client error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'internal', message: 'database secret detail' } },
        500,
      ),
    );

    const error = await fetchPublicConfig().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiClientError);
    if (!(error instanceof ApiClientError)) {
      throw new Error('Expected an ApiClientError');
    }

    expect(error.kind).toBe('api');
    expect(error.code).toBe('internal');
    expect(error.message).not.toContain('database secret detail');
  });
});
