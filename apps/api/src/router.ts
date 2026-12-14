// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { HealthResponse, PublicConfig } from '@bothy/shared';
import {
  GIF_PROVIDER,
  KEY_SUITE,
  MAX_JSON_BODY_BYTES,
  RATE_LIMITS,
} from '@bothy/shared/config';
import type { z } from 'zod';

import type { AppConfig } from './config';
import {
  clientIp,
  consumeRateLimit,
  ipSubject,
} from './auth/rate-limit';
import {
  emptyQuery,
  loginPasswordBody,
  loginTotpBody,
  registerBody,
  saltQuery,
  setupAccountBody,
} from './auth/validation';
import {
  accountPasswordBody,
  auditQuery,
  createInviteBody,
  deleteInvite,
  deleteMember,
  getAudit,
  getInvites,
  getMembers,
  inviteIdParams,
  inviteValidateBody,
  memberIdParams,
  memberRoleBody,
  patchMember,
  postAccountPassword,
  postInvite,
  postInviteValidate,
  postMemberReset,
  postReset,
  postResetValidate,
  resetSubmitBody,
  resetValidateBody,
} from './routes/admin';
import {
  countAccounts,
  getSalt,
  getSession,
  getSetupStatus,
  postLoginPassword,
  postLoginTotp,
  postLogout,
  postRegister,
  postSetupAccount,
  type AuthContext,
} from './routes/auth';
import {
  channelIdParams,
  createChannelBody,
  getChannels,
  patchChannel,
  patchChannelBody,
  postChannel,
} from './routes/channels';
import {
  getKeys,
  getKeysPending,
  grantKeysBody,
  postKeys,
  postKeysRotate,
  rotateKeysBody,
} from './routes/keys';
import { postMessage, sendMessageBody } from './routes/messages';
import {
  getMediaObject,
  mediaIdParams,
  mediaUploadQuery,
  MEDIA_MAX_BODY_BYTES,
  postMedia,
} from './routes/media';
import { getSync, syncQuery } from './routes/sync';
import {
  deletePushSubscribe,
  postPushSubscribe,
  pushSubscribeBody,
  pushUnsubscribeBody,
} from './routes/push';
import { hasActiveInvites } from './db';
import { jsonError, jsonResponse, rateLimited } from './http';

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface RouteInput {
  readonly query: unknown;
  readonly params: unknown;
  readonly body: unknown;
}

interface Route {
  readonly method: HttpMethod;
  readonly mutation: boolean;
  readonly query: z.ZodType;
  readonly params: z.ZodType | null;
  readonly body: z.ZodType | null;
  /** Raw routes accept `application/octet-stream` instead of a JSON body. */
  readonly rawBody: boolean;
  readonly handle: (ctx: AuthContext, input: RouteInput) => Promise<Response>;
}

interface RouteEntry {
  readonly pattern: string;
  readonly dynamic: boolean;
  readonly methods: ReadonlyMap<HttpMethod, Route>;
}

function entry(pattern: string, routes: readonly Route[]): RouteEntry {
  const methods = new Map<HttpMethod, Route>();
  for (const route of routes) {
    methods.set(route.method, route);
  }
  return {
    pattern,
    dynamic: pattern.includes('/:'),
    methods,
  };
}

function getRoute<Q>(
  query: z.ZodType<Q>,
  handle: (ctx: AuthContext, query: Q) => Promise<Response>,
): Route {
  return {
    method: 'GET',
    mutation: false,
    query,
    params: null,
    body: null,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.query as Q),
  };
}

function getParamsRoute<P>(
  params: z.ZodType<P>,
  handle: (ctx: AuthContext, params: P) => Promise<Response>,
): Route {
  return {
    method: 'GET',
    mutation: false,
    query: emptyQuery,
    params,
    body: null,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.params as P),
  };
}

function postRoute<B>(
  body: z.ZodType<B>,
  handle: (ctx: AuthContext, body: B) => Promise<Response>,
): Route {
  return {
    method: 'POST',
    mutation: true,
    query: emptyQuery,
    params: null,
    body,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.body as B),
  };
}

/** A DELETE with a JSON body, used where the secret/selector must not be in a URL. */
function deleteBodyRoute<B>(
  body: z.ZodType<B>,
  handle: (ctx: AuthContext, body: B) => Promise<Response>,
): Route {
  return {
    method: 'DELETE',
    mutation: true,
    query: emptyQuery,
    params: null,
    body,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.body as B),
  };
}

function postRawRoute<Q>(
  query: z.ZodType<Q>,
  handle: (
    ctx: AuthContext,
    query: Q,
    body: Uint8Array,
  ) => Promise<Response>,
): Route {
  return {
    method: 'POST',
    mutation: true,
    query,
    params: null,
    body: null,
    rawBody: true,
    handle: (ctx, input) =>
      handle(ctx, input.query as Q, input.body as Uint8Array),
  };
}

function mutationRoute(handle: (ctx: AuthContext) => Promise<Response>): Route {
  return {
    method: 'POST',
    mutation: true,
    query: emptyQuery,
    params: null,
    body: null,
    rawBody: false,
    handle: (ctx) => handle(ctx),
  };
}

function patchRoute<P, B>(
  params: z.ZodType<P>,
  body: z.ZodType<B>,
  handle: (ctx: AuthContext, params: P, body: B) => Promise<Response>,
): Route {
  return {
    method: 'PATCH',
    mutation: true,
    query: emptyQuery,
    params,
    body,
    rawBody: false,
    handle: (ctx, input) =>
      handle(ctx, input.params as P, input.body as B),
  };
}

function deleteRoute<P>(
  params: z.ZodType<P>,
  handle: (ctx: AuthContext, params: P) => Promise<Response>,
): Route {
  return {
    method: 'DELETE',
    mutation: true,
    query: emptyQuery,
    params,
    body: null,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.params as P),
  };
}

function postParamsMutationRoute<P>(
  params: z.ZodType<P>,
  handle: (ctx: AuthContext, params: P) => Promise<Response>,
): Route {
  return {
    method: 'POST',
    mutation: true,
    query: emptyQuery,
    params,
    body: null,
    rawBody: false,
    handle: (ctx, input) => handle(ctx, input.params as P),
  };
}

async function localRateLimit(
  ctx: AuthContext,
  policy: (typeof RATE_LIMITS)[keyof typeof RATE_LIMITS],
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

async function handleHealth(ctx: AuthContext): Promise<Response> {
  const limited = await localRateLimit(ctx, RATE_LIMITS.configHealth, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }
  return jsonResponse({ ok: true } satisfies HealthResponse);
}

async function handleConfig(ctx: AuthContext): Promise<Response> {
  const limited = await localRateLimit(ctx, RATE_LIMITS.configHealth, ipSubject(ctx.ip));
  if (limited !== null) {
    return limited;
  }

  // M2: setupRequired and joinEnabled come from D1. GIFs are client-direct;
  // push is enabled only when both VAPID keys are present. Never advertise a
  // capability this build cannot serve.
  const [accountCount, joinEnabled] = await Promise.all([
    countAccounts(ctx.db),
    hasActiveInvites(ctx.db, ctx.now.toISOString()),
  ]);
  const config: PublicConfig = {
    serverName: ctx.config.serverName,
    setupRequired: accountCount === 0,
    joinEnabled,
    gifEnabled: ctx.config.gifEnabled,
    ...(ctx.config.gifEnabled && ctx.config.klipyApiKey !== null
      ? { gifProvider: GIF_PROVIDER, gifClientKey: ctx.config.klipyApiKey }
      : {}),
    pushEnabled: ctx.config.pushEnabled,
    ...(ctx.config.pushEnabled && ctx.config.vapidPublicKey !== null
      ? { vapidPublicKey: ctx.config.vapidPublicKey }
      : {}),
    selfPasswordChangeEnabled: ctx.config.allowSelfPasswordChange,
    keySuite: KEY_SUITE,
  };
  return jsonResponse(config);
}

const routeEntries: readonly RouteEntry[] = [
  entry('/api/health', [getRoute(emptyQuery, handleHealth)]),
  entry('/api/config', [getRoute(emptyQuery, handleConfig)]),
  entry('/api/setup', [getRoute(emptyQuery, getSetupStatus)]),
  entry('/api/accounts/salt', [getRoute(saltQuery, getSalt)]),
  entry('/api/setup/account', [postRoute(setupAccountBody, postSetupAccount)]),
  entry('/api/register', [postRoute(registerBody, postRegister)]),
  entry('/api/login/password', [postRoute(loginPasswordBody, postLoginPassword)]),
  entry('/api/login/totp', [postRoute(loginTotpBody, postLoginTotp)]),
  entry('/api/logout', [mutationRoute(postLogout)]),
  entry('/api/session', [getRoute(emptyQuery, getSession)]),
  entry('/api/members', [getRoute(emptyQuery, getMembers)]),
  entry('/api/members/:id', [
    patchRoute(memberIdParams, memberRoleBody, patchMember),
    deleteRoute(memberIdParams, deleteMember),
  ]),
  entry('/api/members/:id/reset', [
    postParamsMutationRoute(memberIdParams, postMemberReset),
  ]),
  entry('/api/invites', [
    getRoute(emptyQuery, getInvites),
    postRoute(createInviteBody, postInvite),
  ]),
  entry('/api/invites/validate', [
    postRoute(inviteValidateBody, postInviteValidate),
  ]),
  entry('/api/invites/:id', [deleteRoute(inviteIdParams, deleteInvite)]),
  entry('/api/reset/validate', [postRoute(resetValidateBody, postResetValidate)]),
  entry('/api/reset', [postRoute(resetSubmitBody, postReset)]),
  entry('/api/account/password', [
    postRoute(accountPasswordBody, postAccountPassword),
  ]),
  entry('/api/audit', [getRoute(auditQuery, getAudit)]),
  entry('/api/keys', [
    getRoute(emptyQuery, getKeys),
    postRoute(grantKeysBody, postKeys),
  ]),
  entry('/api/keys/pending', [getRoute(emptyQuery, getKeysPending)]),
  entry('/api/keys/rotate', [postRoute(rotateKeysBody, postKeysRotate)]),
  entry('/api/sync', [getRoute(syncQuery, getSync)]),
  entry('/api/messages', [postRoute(sendMessageBody, postMessage)]),
  entry('/api/push/subscribe', [
    postRoute(pushSubscribeBody, postPushSubscribe),
    deleteBodyRoute(pushUnsubscribeBody, deletePushSubscribe),
  ]),
  entry('/api/media', [postRawRoute(mediaUploadQuery, postMedia)]),
  entry('/api/media/:id', [getParamsRoute(mediaIdParams, getMediaObject)]),
  entry('/api/channels', [
    getRoute(emptyQuery, getChannels),
    postRoute(createChannelBody, postChannel),
  ]),
  entry('/api/channels/:id', [
    patchRoute(channelIdParams, patchChannelBody, patchChannel),
  ]),
];

const staticRoutes = new Map<string, RouteEntry>();
const dynamicRoutes: RouteEntry[] = [];
for (const routeEntry of routeEntries) {
  if (routeEntry.dynamic) {
    dynamicRoutes.push(routeEntry);
  } else {
    staticRoutes.set(routeEntry.pattern, routeEntry);
  }
}

interface MatchedEntry {
  readonly entry: RouteEntry;
  readonly params: Record<string, string> | null;
}

function matchPattern(
  pattern: string,
  pathname: string,
): Record<string, string> | null {
  const patternParts = pattern.split('/');
  const pathParts = pathname.split('/');
  if (patternParts.length !== pathParts.length) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let index = 0; index < patternParts.length; index += 1) {
    const expected = patternParts[index] ?? '';
    const actual = pathParts[index] ?? '';
    if (expected.startsWith(':')) {
      if (actual.length === 0) {
        return null;
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(actual);
      } catch {
        return null;
      }
      params[expected.slice(1)] = decoded;
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

function findEntry(pathname: string): MatchedEntry | null {
  // Exact routes win, so `/api/invites/validate` is never treated as `:id`.
  const exact = staticRoutes.get(pathname);
  if (exact !== undefined) {
    return { entry: exact, params: null };
  }

  for (const routeEntry of dynamicRoutes) {
    const params = matchPattern(routeEntry.pattern, pathname);
    if (params !== null) {
      return { entry: routeEntry, params };
    }
  }
  return null;
}

function allowedMethods(routeEntry: RouteEntry): string {
  return [...routeEntry.methods.keys()].join(', ');
}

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

function badRequest(): Response {
  return jsonError(400, 'bad_request', 'Bad request');
}

function isJsonContentType(value: string | null): boolean {
  if (value === null) {
    return false;
  }
  return value.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

function isOctetStreamContentType(value: string | null): boolean {
  if (value === null) {
    return false;
  }
  return value.split(';')[0]?.trim().toLowerCase() === 'application/octet-stream';
}

type BodyRead = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false };

/**
 * Read at most `cap` bytes. Content-Length is never trusted and chunked bodies
 * are capped the same way.
 */
async function readBodyCapped(
  request: Request,
  cap: number = MAX_JSON_BODY_BYTES,
): Promise<BodyRead> {
  const stream = request.body;
  if (stream === null) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value !== undefined) {
      total += value.length;
      if (total > cap) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, bytes };
}

function methodNotAllowed(allow?: string): Response {
  return jsonError(405, 'method_not_allowed', 'Method not allowed',
    allow === undefined ? {} : { allow });
}

/**
 * Single API entry point. Order matters:
 * route -> method -> origin -> mutation header -> query/params/body validation.
 * OPTIONS and HEAD therefore return method_not_allowed with no CORS headers,
 * even when the request carries no Origin or X-Bothy header.
 */
export async function handleRequest(
  request: Request,
  config: AppConfig,
  db: D1Database,
  media: R2Bucket,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const url = new URL(request.url);
  const matched = findEntry(url.pathname);

  if (matched === null) {
    if (request.method === 'OPTIONS') {
      return methodNotAllowed();
    }
    return jsonError(404, 'not_found', 'Not found');
  }

  const route = matched.entry.methods.get(request.method as HttpMethod);
  if (route === undefined) {
    return methodNotAllowed(allowedMethods(matched.entry));
  }

  const origin = request.headers.get('Origin');
  if (route.mutation) {
    if (origin === null || origin !== config.allowedOrigin) {
      return jsonError(403, 'forbidden', 'Forbidden');
    }
  } else if (origin !== null && origin !== config.allowedOrigin) {
    return jsonError(403, 'forbidden', 'Forbidden');
  }

  if (route.mutation && request.headers.get('X-Bothy') !== '1') {
    return jsonError(403, 'forbidden', 'Forbidden');
  }

  const query = readQuery(url);
  if (query === null) {
    return badRequest();
  }
  const parsedQuery = route.query.safeParse(query);
  if (!parsedQuery.success) {
    return badRequest();
  }

  let parsedParams: unknown = null;
  if (route.params !== null) {
    const params = route.params.safeParse(matched.params ?? {});
    if (!params.success) {
      return badRequest();
    }
    parsedParams = params.data;
  }

  const ctx: AuthContext = {
    request,
    config,
    db,
    media,
    now: new Date(),
    ip: clientIp(request),
    waitUntil,
  };

  if (route.rawBody) {
    if (!isOctetStreamContentType(request.headers.get('Content-Type'))) {
      return jsonError(415, 'unsupported_media_type', 'Unsupported media type');
    }

    const body = await readBodyCapped(request, MEDIA_MAX_BODY_BYTES);
    if (!body.ok) {
      return jsonError(413, 'payload_too_large', 'Payload too large');
    }

    return route.handle(ctx, {
      query: parsedQuery.data,
      params: parsedParams,
      body: body.bytes,
    });
  }

  if (route.body === null) {
    return route.handle(ctx, {
      query: parsedQuery.data,
      params: parsedParams,
      body: null,
    });
  }

  if (!isJsonContentType(request.headers.get('Content-Type'))) {
    return jsonError(415, 'unsupported_media_type', 'Unsupported media type');
  }

  const body = await readBodyCapped(request);
  if (!body.ok) {
    return jsonError(413, 'payload_too_large', 'Payload too large');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(new TextDecoder().decode(body.bytes));
  } catch {
    return badRequest();
  }

  const parsedBody = route.body.safeParse(parsedJson);
  if (!parsedBody.success) {
    return badRequest();
  }

  return route.handle(ctx, {
    query: parsedQuery.data,
    params: parsedParams,
    body: parsedBody.data,
  });
}
