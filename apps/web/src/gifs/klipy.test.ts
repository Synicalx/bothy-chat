// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it, vi } from 'vitest';
import {
  GIF_CONTENT_FILTER,
  GIF_MAX_RESPONSE_BYTES,
  GIF_RESULT_LIMIT,
  GIF_TIMEOUT_MS,
  MAX_GIF_QUERY_LENGTH,
} from '@bothy/shared/config';

import { GifSearchError, searchGifs, type GifSearchResult } from './klipy';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fixedFetch(response: Response): typeof fetch {
  return vi.fn(async () => response) as unknown as typeof fetch;
}

function firstCall(fetchImpl: typeof fetch): [string, RequestInit] {
  const calls = (
    fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }
  ).mock.calls;
  const call = calls[0];
  if (call === undefined) {
    throw new Error('fetch was not called');
  }
  return call;
}

function callUrl(fetchImpl: typeof fetch): string {
  return firstCall(fetchImpl)[0];
}

function payloadWith(items: readonly unknown[]): unknown {
  return { result: true, data: { data: items } };
}

async function errorOf(promise: Promise<unknown>): Promise<GifSearchError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GifSearchError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the search to fail');
}

describe('searchGifs URLs', () => {
  it('loads trending for an empty or whitespace query', async () => {
    const fetchImpl = fixedFetch(jsonResponse(payloadWith([])));
    const key = 'test key/with+chars';

    await searchGifs({ apiKey: key, query: '   ', fetchImpl });

    expect(callUrl(fetchImpl)).toBe(
      `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/trending` +
        `?per_page=${GIF_RESULT_LIMIT}&content_filter=${GIF_CONTENT_FILTER}`,
    );
  });

  it('searches with the exact trimmed, length-capped query', async () => {
    const fetchImpl = fixedFetch(jsonResponse(payloadWith([])));
    const query = `  ${'a'.repeat(MAX_GIF_QUERY_LENGTH + 10)} & more  `;

    await searchGifs({ apiKey: 'client-1', query, fetchImpl });

    const url = callUrl(fetchImpl);
    expect(url.startsWith('https://api.klipy.com/api/v1/client-1/gifs/search?')).toBe(
      true,
    );
    expect(url).toContain(`q=${'a'.repeat(MAX_GIF_QUERY_LENGTH)}`);
    expect(url).toContain(`per_page=${GIF_RESULT_LIMIT}`);
    expect(url).toContain(`content_filter=${GIF_CONTENT_FILTER}`);
    expect(url).not.toContain('%20%26');
  });

  it('sends the JSON accept header and no credentials', async () => {
    const fetchImpl = fixedFetch(jsonResponse(payloadWith([])));

    await searchGifs({ apiKey: 'client-1', query: 'cats', fetchImpl });

    const init = firstCall(fetchImpl)[1];
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.headers).toEqual({ Accept: 'application/json' });
  });
});

describe('searchGifs failures', () => {
  it('reports a timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ) as unknown as typeof fetch;

      const promise = errorOf(
        searchGifs({ apiKey: 'client-1', query: 'cats', fetchImpl }),
      );
      await vi.advanceTimersByTimeAsync(GIF_TIMEOUT_MS);

      await expect(promise).resolves.toMatchObject({ code: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps 429 to rate_limited', async () => {
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(new Response('slow down', { status: 429 })),
      }),
    );

    expect(error.code).toBe('rate_limited');
  });

  it('maps a server failure to network', async () => {
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(new Response('nope', { status: 503 })),
      }),
    );

    expect(error.code).toBe('network');
  });

  it('maps a client failure to invalid_response', async () => {
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(new Response('bad request', { status: 400 })),
      }),
    );

    expect(error.code).toBe('invalid_response');
  });

  it('rejects invalid JSON', async () => {
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(new Response('not json', { status: 200 })),
      }),
    );

    expect(error.code).toBe('invalid_response');
  });

  it('rejects a payload without a data array', async () => {
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(jsonResponse({ result: true, data: {} })),
      }),
    );

    expect(error.code).toBe('invalid_response');
  });

  it('rejects an oversized body before parsing', async () => {
    const body = 'x'.repeat(GIF_MAX_RESPONSE_BYTES + 1);
    const error = await errorOf(
      searchGifs({
        apiKey: 'client-1',
        query: '',
        fetchImpl: fixedFetch(new Response(body, { status: 200 })),
      }),
    );

    expect(error.code).toBe('invalid_response');
  });

  it('maps a thrown fetch failure to network', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;

    const error = await errorOf(
      searchGifs({ apiKey: 'client-1', query: '', fetchImpl }),
    );

    expect(error.code).toBe('network');
  });
});

describe('searchGifs results', () => {
  it('selects renditions, dimensions, and preserves provider order', async () => {
    const payload = payloadWith([
      {
        id: 'first',
        slug: 'first-slug',
        title: '  First  ',
        file: {
          sm: {
            webp: { url: 'https://static.klipy.com/sm/first.webp', width: 120, height: 90 },
            gif: { url: 'https://static.klipy.com/sm/first.gif', width: 120, height: 90 },
          },
          md: {
            gif: { url: 'https://static.klipy.com/md/first.gif', width: 400, height: 300 },
            webp: { url: 'https://static.klipy.com/md/first.webp', width: 400, height: 300 },
          },
          hd: {
            gif: { url: 'https://static.klipy.com/hd/first.gif', width: 800, height: 600 },
          },
        },
      },
      {
        id: 'second',
        title: 'Second',
        file: {
          md: {
            webp: { url: 'https://static1.klipy.com/md/second.webp', width: 200, height: 100 },
          },
          hd: {
            gif: { url: 'https://static2.klipy.com/hd/second.gif', width: 640, height: 320 },
          },
        },
      },
      {
        id: 'bad-host',
        title: 'Bad',
        file: {
          sm: {
            webp: { url: 'https://evil.example/sm.webp', width: 10, height: 10 },
            gif: { url: 'https://evil.example/sm.gif', width: 10, height: 10 },
          },
          md: {
            gif: { url: 'https://evil.example/md.gif', width: 10, height: 10 },
            webp: { url: 'https://evil.example/md.webp', width: 10, height: 10 },
          },
          hd: {
            gif: { url: 'https://evil.example/hd.gif', width: 10, height: 10 },
            webp: { url: 'https://evil.example/hd.webp', width: 10, height: 10 },
          },
        },
      },
      {
        slug: 'third-slug',
        file: {
          sm: {
            gif: { url: 'https://static.klipy.com/sm/third.gif', width: 50, height: 40 },
          },
          md: {
            gif: { url: 'https://static.klipy.com/md/third.gif', width: 300, height: 240 },
          },
        },
      },
      {
        id: 'no-media',
        file: {},
      },
    ]);

    const results: readonly GifSearchResult[] = await searchGifs({
      apiKey: 'client-1',
      query: 'hello',
      fetchImpl: fixedFetch(jsonResponse(payload)),
    });

    expect(results).toEqual([
      {
        id: 'first',
        url: 'https://static.klipy.com/md/first.gif',
        previewUrl: 'https://static.klipy.com/sm/first.webp',
        width: 400,
        height: 300,
        title: 'First',
      },
      {
        id: 'second',
        url: 'https://static2.klipy.com/hd/second.gif',
        previewUrl: 'https://static1.klipy.com/md/second.webp',
        width: 640,
        height: 320,
        title: 'Second',
      },
      {
        id: 'third-slug',
        url: 'https://static.klipy.com/md/third.gif',
        previewUrl: 'https://static.klipy.com/sm/third.gif',
        width: 300,
        height: 240,
      },
    ]);
  });

  it('falls back through the preview and full preference lists', async () => {
    const payload = payloadWith([
      {
        id: 'fallback',
        file: {
          sm: {
            webp: { url: 'https://evil.example/sm.webp', width: 1, height: 1 },
            gif: { url: 'https://static.klipy.com/sm.gif', width: 100, height: 80 },
          },
          md: {
            gif: { url: 'https://evil.example/md.gif', width: 1, height: 1 },
            webp: { url: 'https://static.klipy.com/md.webp', width: 320, height: 240 },
          },
          hd: {
            gif: { url: 'https://evil.example/hd.gif', width: 1, height: 1 },
            webp: { url: 'https://static.klipy.com/hd.webp', width: 640, height: 480 },
          },
        },
      },
    ]);

    const results = await searchGifs({
      apiKey: 'client-1',
      query: 'hello',
      fetchImpl: fixedFetch(jsonResponse(payload)),
    });

    expect(results).toEqual([
      {
        id: 'fallback',
        url: 'https://static.klipy.com/sm.gif',
        previewUrl: 'https://static.klipy.com/sm.gif',
        width: 100,
        height: 80,
      },
    ]);
  });

  it('returns an empty list for an empty data array', async () => {
    const results = await searchGifs({
      apiKey: 'client-1',
      query: 'nothing',
      fetchImpl: fixedFetch(jsonResponse(payloadWith([]))),
    });

    expect(results).toEqual([]);
  });
});
