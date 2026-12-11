import type { ApiErrorCode, ApiErrorResponse } from '@bothy/shared';

/**
 * Every JSON response, including errors, carries the API cache and sniffing
 * headers. No CORS headers are ever emitted.
 */
function baseHeaders(): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return headers;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: baseHeaders(),
  });
}

export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  allow?: string,
): Response {
  const body: ApiErrorResponse = { error: { code, message } };
  const response = jsonResponse(body, status);
  if (allow !== undefined) {
    response.headers.set('Allow', allow);
  }
  return response;
}

export function internalError(): Response {
  return jsonError(500, 'internal', 'Internal server error');
}
