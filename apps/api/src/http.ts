import type { ApiErrorCode, ApiErrorResponse } from '@bothy/shared';

/**
 * Every JSON response, including errors, carries the API cache, sniffing, and
 * security headers. No CORS headers are ever emitted.
 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export const SESSION_COOKIE = 'sid';

function applySecurityHeaders(headers: Headers): Headers {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  return headers;
}

function baseHeaders(): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return applySecurityHeaders(headers);
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: baseHeaders(),
  });
}

export interface ErrorOptions {
  readonly allow?: string;
  readonly retryAfterSeconds?: number;
  readonly headers?: Readonly<Record<string, string>>;
}

export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  options: ErrorOptions = {},
): Response {
  const body: ApiErrorResponse = { error: { code, message } };
  const response = jsonResponse(body, status);
  if (options.allow !== undefined) {
    response.headers.set('Allow', options.allow);
  }
  if (options.retryAfterSeconds !== undefined) {
    response.headers.set('Retry-After', String(options.retryAfterSeconds));
  }
  if (options.headers !== undefined) {
    for (const [name, value] of Object.entries(options.headers)) {
      response.headers.set(name, value);
    }
  }
  return response;
}

export function noContentResponse(
  headers: Readonly<Record<string, string>> = {},
): Response {
  const responseHeaders = applySecurityHeaders(new Headers());
  for (const [name, value] of Object.entries(headers)) {
    responseHeaders.set(name, value);
  }
  return new Response(null, { status: 204, headers: responseHeaders });
}

export function internalError(): Response {
  return jsonError(500, 'internal', 'Internal server error');
}

export function rateLimited(retryAfterSeconds: number): Response {
  return jsonError(429, 'rate_limited', 'Too many requests', { retryAfterSeconds });
}

/** Build the `sid` Set-Cookie value for a fresh session. */
export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

/** Build a Set-Cookie value that clears the session cookie. */
export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

/** Read one cookie value from a Cookie header without a dependency. */
export function readCookie(cookieHeader: string | null, name: string): string | null {
  if (cookieHeader === null || cookieHeader.length === 0) {
    return null;
  }
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const key = part.slice(0, separator).trim();
    if (key === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}
