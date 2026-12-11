import { KEY_SUITE } from '@bothy/shared/config';
import type { HealthResponse, PublicConfig } from '@bothy/shared';
import { z } from 'zod';

import type { AppConfig } from './config';
import { jsonError, jsonResponse } from './http';

/**
 * The M1 health and config routes have no query parameters. Strict empty
 * schemas make unknown or duplicate query keys a `bad_request` before any
 * handler runs.
 */
const emptyQuery = z.strictObject({});

interface QuerySchema {
  safeParse(input: unknown): { readonly success: boolean };
}

interface Route {
  readonly query: QuerySchema;
  readonly handle: (config: AppConfig) => unknown;
}

function publicConfig(config: AppConfig): PublicConfig {
  // M1 placeholders: the bootstrap/setup flow arrives in M2, and GIF search
  // and push are not implemented until M7/M8. Never advertise a capability the
  // running build cannot serve. Replace these as the corresponding milestones
  // land.
  const setupRequired = true;
  const gifEnabled = false;
  const pushEnabled = false;

  return {
    serverName: config.serverName,
    setupRequired,
    gifEnabled,
    pushEnabled,
    selfPasswordChangeEnabled: config.allowSelfPasswordChange,
    keySuite: KEY_SUITE,
  };
}

const routes: ReadonlyMap<string, Route> = new Map([
  [
    '/api/health',
    {
      query: emptyQuery,
      handle: () => ({ ok: true } satisfies HealthResponse),
    },
  ],
  [
    '/api/config',
    {
      query: emptyQuery,
      handle: publicConfig,
    },
  ],
]);

function readQuery(url: URL): Record<string, string> | null {
  const keys = new Set<string>();

  for (const [key] of url.searchParams) {
    if (keys.has(key)) {
      return null;
    }
    keys.add(key);
  }

  // Object.fromEntries creates own data properties, including for keys such as
  // `__proto__`, so strict schemas can reject them like any other unknown key.
  return Object.fromEntries(url.searchParams);
}

export function handleRequest(request: Request, config: AppConfig): Response {
  const url = new URL(request.url);

  if (request.method !== 'GET') {
    return jsonError(405, 'method_not_allowed', 'Method not allowed', 'GET');
  }

  // GET/HEAD reads may omit Origin; a supplied Origin must be the exact
  // configured origin. `Origin: null` therefore falls through as a mismatch.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== config.allowedOrigin) {
    return jsonError(403, 'forbidden', 'Forbidden');
  }

  const route = routes.get(url.pathname);
  if (route === undefined) {
    return jsonError(404, 'not_found', 'Not found');
  }

  const query = readQuery(url);
  if (query === null || !route.query.safeParse(query).success) {
    return jsonError(400, 'bad_request', 'Bad request');
  }

  return jsonResponse(route.handle(config));
}
