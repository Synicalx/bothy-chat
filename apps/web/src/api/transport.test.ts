// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApiClientError,
  deleteJson,
  deleteNoBody,
  postJson,
} from './transport';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function lastInit(): RequestInit {
  const init = fetchMock.mock.calls[0]?.[1];
  if (init === undefined) {
    throw new Error('fetch was not called with init');
  }
  return init;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('postJson', () => {
  it('sends a same-origin JSON mutation without an Origin header', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await expect(postJson('/api/example', { value: 1 })).resolves.toEqual({ ok: true });

    const init = lastInit();
    const headers = init.headers as Record<string, string>;

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/example');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBe('{"value":1}');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Accept).toBe('application/json');
    expect(headers['X-Bothy']).toBe('1');
    expect(headers.Origin).toBeUndefined();
  });

  it('adds documented per-route headers without letting them win over defaults', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await postJson('/api/setup/account', {}, { headers: { 'X-Setup-Token': 'token' } });

    const headers = lastInit().headers as Record<string, string>;
    expect(headers['X-Setup-Token']).toBe('token');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('returns undefined for 204 without parsing a body', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(postJson('/api/logout', {})).resolves.toBeUndefined();
  });

  it('returns undefined for a successful response with no body', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));

    await expect(postJson('/api/push/subscribe', {})).resolves.toBeUndefined();
  });

  it('maps an API error envelope to a generic client error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'conflict', message: 'internal winning detail' } },
        409,
      ),
    );

    const error = await postJson('/api/example', {}).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiClientError);
    if (!(error instanceof ApiClientError)) {
      throw new Error('Expected ApiClientError');
    }
    expect(error.kind).toBe('api');
    expect(error.code).toBe('conflict');
    expect(error.message).not.toContain('internal winning detail');
  });

  it('keeps an unparseable error envelope as an api error with no code', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 500 }));

    await expect(postJson('/api/example', {})).rejects.toMatchObject({
      kind: 'api',
      code: undefined,
    });
  });

  it('maps network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(postJson('/api/example', {})).rejects.toMatchObject({
      kind: 'network',
    });
  });

  it('maps an unparseable success to invalid_response', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }));

    await expect(postJson('/api/example', {})).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });
});

describe('deleteJson', () => {
  it('sends a same-origin DELETE with the JSON mutation headers', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      deleteJson('/api/push/subscribe', { endpoint: 'https://push.example.test/x' }),
    ).resolves.toBeUndefined();

    const init = lastInit();
    const headers = init.headers as Record<string, string>;
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/push/subscribe');
    expect(init.method).toBe('DELETE');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBe('{"endpoint":"https://push.example.test/x"}');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Bothy']).toBe('1');
    expect(headers.Origin).toBeUndefined();
  });
});

describe('deleteNoBody', () => {
  it('sends a same-origin DELETE with no body or content type', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      deleteNoBody('/api/invites/00000000-0000-4000-8000-000000000000'),
    ).resolves.toBeUndefined();

    const init = lastInit();
    const headers = init.headers as Record<string, string>;
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/invites/00000000-0000-4000-8000-000000000000',
    );
    expect(init.method).toBe('DELETE');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBeUndefined();
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers.Accept).toBe('application/json');
    expect(headers['X-Bothy']).toBe('1');
    expect(headers.Origin).toBeUndefined();
  });

  it('maps an API error envelope to a generic client error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'not_found', message: 'internal winning detail' } },
        404,
      ),
    );

    await expect(deleteNoBody('/api/invites/missing')).rejects.toMatchObject({
      kind: 'api',
      code: 'not_found',
    });
  });
});
