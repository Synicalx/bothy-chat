// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  GIF_API_HOST,
  GIF_CONTENT_FILTER,
  GIF_MAX_RESPONSE_BYTES,
  GIF_MEDIA_HOSTS,
  GIF_RESULT_LIMIT,
  GIF_TIMEOUT_MS,
  MAX_GIF_QUERY_LENGTH,
} from '@bothy/shared/config';
import { z } from 'zod';

/**
 * The client-direct KLIPY search client.
 *
 * The browser calls KLIPY itself: nothing is proxied, cached, re-uploaded, or
 * encrypted. The API key is a public client key delivered through
 * `/api/config`. This module never logs the key, the query, the response body,
 * or the resulting URLs.
 */

export interface GifSearchResult {
  readonly id: string;
  readonly url: string;
  readonly previewUrl: string;
  readonly width: number;
  readonly height: number;
  readonly title?: string;
}

export type GifSearchErrorCode =
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'invalid_response';

export class GifSearchError extends Error {
  readonly code: GifSearchErrorCode;

  constructor(code: GifSearchErrorCode) {
    super(`GIF search failed: ${code}`);
    this.name = 'GifSearchError';
    this.code = code;
  }
}

const renditionSchema = z.object({
  url: z.string().min(1),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});

const renderingsSchema = z.object({
  gif: renditionSchema.optional(),
  webp: renditionSchema.optional(),
});

const fileSchema = z.object({
  hd: renderingsSchema.optional(),
  md: renderingsSchema.optional(),
  sm: renderingsSchema.optional(),
});

const itemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  slug: z.string().optional(),
  title: z.string().optional(),
  file: fileSchema.optional(),
});

const payloadSchema = z.object({
  data: z.object({
    data: z.array(z.unknown()),
  }),
});

type Rendition = z.infer<typeof renditionSchema>;
type Renderings = z.infer<typeof renderingsSchema>;

const MAX_PROVIDER_URL_LENGTH = 2_048;
const MAX_ID_LENGTH = 200;
const MAX_TITLE_LENGTH = 200;

/** Only https on a known KLIPY media host is allowed into an envelope. */
export function isAllowedGifMediaUrl(value: string): boolean {
  if (value.length === 0 || value.length > MAX_PROVIDER_URL_LENGTH) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      GIF_MEDIA_HOSTS.some((host) => host === url.hostname)
    );
  } catch {
    return false;
  }
}

function validRendition(value: unknown): Rendition | null {
  const parsed = renditionSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }
  if (!Number.isSafeInteger(parsed.data.width)) {
    return null;
  }
  if (!Number.isSafeInteger(parsed.data.height)) {
    return null;
  }
  if (!isAllowedGifMediaUrl(parsed.data.url)) {
    return null;
  }
  return parsed.data;
}

function pickRendition(
  renderings: Renderings | undefined,
  order: readonly ('gif' | 'webp')[],
): Rendition | null {
  if (renderings === undefined) {
    return null;
  }
  for (const key of order) {
    const rendition = validRendition(renderings[key]);
    if (rendition !== null) {
      return rendition;
    }
  }
  return null;
}

function toResult(value: unknown): GifSearchResult | null {
  const parsed = itemSchema.safeParse(value);
  if (!parsed.success) {
    return null;
  }

  const item = parsed.data;
  const rawId = item.id ?? item.slug;
  if (rawId === undefined || rawId === null) {
    return null;
  }
  const id = String(rawId).slice(0, MAX_ID_LENGTH);
  if (id.length === 0) {
    return null;
  }

  const file = item.file;
  // Preview preference is fixed: sm.webp, sm.gif, md.webp, md.gif.
  const preview =
    pickRendition(file?.sm, ['webp', 'gif']) ??
    pickRendition(file?.md, ['webp', 'gif']);
  // Full preference is fixed: md.gif, hd.gif, sm.gif, md.webp, hd.webp.
  const full =
    pickRendition(file?.md, ['gif']) ??
    pickRendition(file?.hd, ['gif']) ??
    pickRendition(file?.sm, ['gif']) ??
    pickRendition(file?.md, ['webp']) ??
    pickRendition(file?.hd, ['webp']);

  if (preview === null || full === null) {
    return null;
  }

  const title = item.title?.trim();
  return {
    id,
    url: full.url,
    previewUrl: preview.url,
    width: full.width,
    height: full.height,
    ...(title === undefined || title.length === 0
      ? {}
      : { title: title.slice(0, MAX_TITLE_LENGTH) }),
  };
}

async function readCappedBody(response: Response): Promise<string> {
  if (response.body === null) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > GIF_MAX_RESPONSE_BYTES) {
      throw new GifSearchError('invalid_response');
    }
    return new TextDecoder().decode(buffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined) {
        continue;
      }
      total += value.byteLength;
      if (total > GIF_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new GifSearchError('invalid_response');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function searchUrl(apiKey: string, query: string): string {
  const base = `https://${GIF_API_HOST}/api/v1/${encodeURIComponent(apiKey)}/gifs`;
  const trimmed = query.trim().slice(0, MAX_GIF_QUERY_LENGTH);
  const tail = `per_page=${GIF_RESULT_LIMIT}&content_filter=${GIF_CONTENT_FILTER}`;

  if (trimmed.length === 0) {
    return `${base}/trending?${tail}`;
  }
  return `${base}/search?q=${encodeURIComponent(trimmed)}&${tail}`;
}

/**
 * Search KLIPY, or load trending GIFs for an empty query. Results keep provider
 * order; entries whose media is missing, malformed, or not on a KLIPY host are
 * skipped rather than reordered.
 */
export async function searchGifs(input: {
  apiKey: string;
  query: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<GifSearchResult[]> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = searchUrl(input.apiKey, input.query);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, GIF_TIMEOUT_MS);

  const callerSignal = input.signal;
  const forwardAbort = (): void => {
    controller.abort();
  };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 429) {
        throw new GifSearchError('rate_limited');
      }
      if (response.status >= 500) {
        throw new GifSearchError('network');
      }
      throw new GifSearchError('invalid_response');
    }

    const body = await readCappedBody(response);

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new GifSearchError('invalid_response');
    }

    const parsed = payloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new GifSearchError('invalid_response');
    }

    const results: GifSearchResult[] = [];
    for (const item of parsed.data.data.data) {
      const result = toResult(item);
      if (result !== null) {
        results.push(result);
      }
    }
    return results;
  } catch (error) {
    if (error instanceof GifSearchError) {
      throw error;
    }
    if (timedOut) {
      throw new GifSearchError('timeout');
    }
    if (callerSignal?.aborted === true) {
      // The caller cancelled, for example because the query changed or the
      // picker unmounted. Preserve the original abort so callers can ignore it.
      throw error;
    }
    throw new GifSearchError('network');
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}
