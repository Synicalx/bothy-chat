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

const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
  }),
});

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
    let code: ApiErrorCode | undefined;

    try {
      const parsed = errorEnvelopeSchema.safeParse(await response.json());
      if (parsed.success) {
        code = parsed.data.error.code;
      }
    } catch {
      // A malformed error envelope is still just a failed request.
    }

    throw new ApiClientError('api', code);
  }

  try {
    return await response.json();
  } catch {
    throw new ApiClientError('invalid_response');
  }
}
