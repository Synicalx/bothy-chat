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

async function sendJson(
  method: 'POST' | 'PATCH',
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

  try {
    return await response.json();
  } catch {
    throw new ApiClientError('invalid_response');
  }
}
