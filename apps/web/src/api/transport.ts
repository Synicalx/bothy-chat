// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { API_ERROR_CODES, type ApiErrorCode } from '@bothy/shared';
import { z } from 'zod';

export type ApiFailureKind = 'network' | 'api' | 'invalid_response';

/**
 * A deliberately small, user-safe failure. The API's error message is never
 * copied into this error, so internal detail cannot reach the UI or logs.
 */
export class ApiClientError extends Error {
  readonly kind: ApiFailureKind;
  readonly code: ApiErrorCode | undefined;

  constructor(kind: ApiFailureKind, code?: ApiErrorCode) {
    super('API request failed');
    this.name = 'ApiClientError';
    this.kind = kind;
    this.code = code;
  }
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
  /**
   * Documented per-route headers only (for example `X-Setup-Token`). The
   * transport's own headers always win, and Origin is never set.
   */
  readonly headers?: Readonly<Record<string, string>>;
}

const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
  }),
});

async function readErrorCode(response: Response): Promise<ApiErrorCode | undefined> {
  try {
    const parsed = errorEnvelopeSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.error.code : undefined;
  } catch {
    // A malformed error envelope is still just a failed request.
    return undefined;
  }
}

/**
 * Same-origin JSON transport. It never sets Origin or CORS headers: the
 * browser supplies what it needs for a normal same-origin request.
 */
export async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  let response: Response;

  try {
    response = await fetch(path, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      signal,
    });
  } catch {
    throw new ApiClientError('network');
  }

  if (!response.ok) {
    throw new ApiClientError('api', await readErrorCode(response));
  }

  try {
    return await response.json();
  } catch {
    throw new ApiClientError('invalid_response');
  }
}

/**
 * Same-origin JSON mutation. Sends the documented `X-Bothy: 1` CSRF header and
 * the JSON content type; `credentials: 'same-origin'` lets the browser attach
 * the session cookie. Origin is left to the browser and never set here.
 */
export async function postJson(
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<unknown> {
  return sendJson('POST', path, body, options);
}

/** PATCH variant of `postJson`. Used by admin channel edits. */
export async function patchJson(
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<unknown> {
  return sendJson('PATCH', path, body, options);
}

/** DELETE variant of `postJson`, used for push unsubscription. */
export async function deleteJson(
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<unknown> {
  return sendJson('DELETE', path, body, options);
}

/**
 * DELETE variant for routes that take no request body (for example
 * `/api/invites/:id`). It still sends the documented CSRF header and cookie,
 * but no JSON content type or payload.
 */
export async function deleteNoBody(
  path: string,
  options: RequestOptions = {},
): Promise<void> {
  let response: Response;

  try {
    response = await fetch(path, {
      method: 'DELETE',
      headers: {
        ...options.headers,
        Accept: 'application/json',
        'X-Bothy': '1',
      },
      credentials: 'same-origin',
      signal: options.signal,
    });
  } catch {
    throw new ApiClientError('network');
  }

  if (!response.ok) {
    throw new ApiClientError('api', await readErrorCode(response));
  }
}

/**
 * Upload raw ciphertext. Media upload is the only octet-stream route: the body
 * is already an encrypted `0x01` blob, so no JSON wrapper is created here.
 */
export async function postBytes(
  path: string,
  body: Uint8Array,
  options: RequestOptions = {},
): Promise<unknown> {
  let response: Response;

  // Copy into a plain ArrayBuffer: `Uint8Array<ArrayBufferLike>` is not a
  // `BodyInit` because its backing store could be shared.
  const buffer = new ArrayBuffer(body.byteLength);
  new Uint8Array(buffer).set(body);

  try {
    response = await fetch(path, {
      method: 'POST',
      headers: {
        ...options.headers,
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
        'X-Bothy': '1',
      },
      credentials: 'same-origin',
      body: buffer,
      signal: options.signal,
    });
  } catch {
    throw new ApiClientError('network');
  }

  if (!response.ok) {
    throw new ApiClientError('api', await readErrorCode(response));
  }

  try {
    return await response.json();
  } catch {
    throw new ApiClientError('invalid_response');
  }
}

/**
 * Download an opaque media blob. Media responses are not JSON, so a failure is
 * classified from the JSON error envelope before the body is read as bytes.
 */
export async function getBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  let response: Response;

  try {
    response = await fetch(path, {
      method: 'GET',
      headers: { Accept: 'application/octet-stream' },
      credentials: 'same-origin',
      signal,
    });
  } catch {
    throw new ApiClientError('network');
  }

  if (!response.ok) {
    throw new ApiClientError('api', await readErrorCode(response));
  }

  try {
    return await response.blob();
  } catch {
    throw new ApiClientError('invalid_response');
  }
}

async function sendJson(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<unknown> {
  const payload = JSON.stringify(body);
  let response: Response;

  try {
    response = await fetch(path, {
      method,
      headers: {
        ...options.headers,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Bothy': '1',
      },
      credentials: 'same-origin',
      body: payload,
      signal: options.signal,
    });
  } catch {
    throw new ApiClientError('network');
  }

  if (!response.ok) {
    throw new ApiClientError('api', await readErrorCode(response));
  }

  if (response.status === 204) {
    return undefined;
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new ApiClientError('invalid_response');
  }

  // A successful response may legitimately have no body (some 201 routes).
  if (text.length === 0) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    throw new ApiClientError('invalid_response');
  }
}
