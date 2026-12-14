// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  GrantSealsResponse,
  KeysPendingResponse,
  KeysResponse,
  PendingMember,
  RotateKeysResponse,
} from '@bothy/shared';
import {
  KEY_SUITE,
  MAX_SEALS_PER_REQUEST,
  RATE_LIMITS,
  type RateLimitPolicy,
} from '@bothy/shared/config';
import { z } from 'zod';

import { requireSession } from '../auth/guards';
import { accountSubject, consumeRateLimit } from '../auth/rate-limit';
import { base64ToBytes } from '../crypto';
import {
  getRotationState,
  getServerKey,
  getServerKeyVersion,
  grantServerKeys,
  listAccountKeyTargets,
  listActiveAccountSealVersions,
  listActiveKeyMembers,
  listServerKeysForAccount,
  rotateServerKeysBatch,
} from '../db';
import type { CreateServerKeyInput } from '../db';
import { jsonError, jsonResponse, rateLimited } from '../http';
import type { AuthContext } from './auth';

/* -------------------------------------------------------------------------- */
/* Seal framing                                                               */
/* -------------------------------------------------------------------------- */

/** `0x02` hybrid seal: version, suite, X-Wing ciphertext, nonce, tag. */
const SEAL_BLOB_BYTES = 1_194;
const SEAL_BLOB_VERSION = 0x02;
const SEAL_SUITE_XWING_V1 = 0x01;

function decodeSealBlob(value: string): Uint8Array | null {
  const bytes = base64ToBytes(value);
  if (
    bytes === null ||
    bytes.length !== SEAL_BLOB_BYTES ||
    bytes[0] !== SEAL_BLOB_VERSION
  ) {
    return null;
  }
  return bytes;
}

/** The suite byte of a shape-valid seal, or null when the framing is wrong. */
function sealSuite(value: string): number | null {
  const bytes = decodeSealBlob(value);
  return bytes === null ? null : (bytes[1] ?? null);
}

const sealedKeySchema = z
  .string()
  .refine((value) => decodeSealBlob(value) !== null, {
    message: 'sealedKey must be a 1194 byte 0x02 seal',
  });

const safeNonNegative = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const safePositive = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

export const grantKeysBody = z
  .strictObject({
    seals: z
      .array(
        z.strictObject({
          accountId: safePositive,
          keyVersion: safePositive,
          sealedKey: sealedKeySchema,
        }),
      )
      .min(1)
      .max(MAX_SEALS_PER_REQUEST),
  })
  .refine(
    (body) =>
      new Set(body.seals.map((seal) => `${seal.accountId}:${seal.keyVersion}`))
        .size === body.seals.length,
    { message: 'duplicate (accountId, keyVersion) seal', path: ['seals'] },
  );

export const rotateKeysBody = z
  .strictObject({
    fromVersion: safeNonNegative,
    toVersion: safePositive,
    seals: z
      .array(
        z.strictObject({
          accountId: safePositive,
          sealedKey: sealedKeySchema,
        }),
      )
      .min(1)
      .max(MAX_SEALS_PER_REQUEST),
  })
  .refine((body) => body.toVersion === body.fromVersion + 1, {
    message: 'toVersion must be fromVersion + 1',
    path: ['toVersion'],
  })
  .refine(
    (body) =>
      new Set(body.seals.map((seal) => seal.accountId)).size ===
      body.seals.length,
    { message: 'duplicate accountId seal', path: ['seals'] },
  );

type GrantKeysBody = z.infer<typeof grantKeysBody>;
type RotateKeysBody = z.infer<typeof rotateKeysBody>;

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function badRequest(): Response {
  return jsonError(400, 'bad_request', 'Bad request');
}

function unsupportedSuite(): Response {
  return jsonError(400, 'unsupported_suite', 'Unsupported key suite');
}

function forbidden(): Response {
  return jsonError(403, 'forbidden', 'Forbidden');
}

function notFound(): Response {
  return jsonError(404, 'not_found', 'Not found');
}

function conflict(): Response {
  return jsonError(409, 'conflict', 'Conflict');
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

async function enforce(
  ctx: AuthContext,
  policy: RateLimitPolicy,
  subject: string,
): Promise<Response | null> {
  const decision = await consumeRateLimit(ctx.db, policy, subject, ctx.now);
  return decision.allowed ? null : rateLimited(decision.retryAfterSeconds);
}

/**
 * Validate the target accounts for a batch. An unknown id is `not_found`, and a
 * target whose bundle suite is not the instance suite is `unsupported_suite`.
 * Disabled accounts are allowed: a seal written for them is harmless and the
 * account never gets a session.
 */
async function validateTargets(
  ctx: AuthContext,
  accountIds: readonly number[],
): Promise<Response | null> {
  const unique = [...new Set(accountIds)];
  const targets = await listAccountKeyTargets(ctx.db, unique);
  if (targets.length !== unique.length) {
    return notFound();
  }

  for (const target of targets) {
    if (target.keySuite !== KEY_SUITE) {
      return unsupportedSuite();
    }
  }
  return null;
}

function hasUnsupportedSealSuite(
  seals: readonly { readonly sealedKey: string }[],
): boolean {
  return seals.some((seal) => sealSuite(seal.sealedKey) !== SEAL_SUITE_XWING_V1);
}

/* -------------------------------------------------------------------------- */
/* GET /api/keys                                                              */
/* -------------------------------------------------------------------------- */

export async function getKeys(ctx: AuthContext): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.keysRead,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const account = authenticated.value.account;
  const [keyVersion, rotationState, rows] = await Promise.all([
    getServerKeyVersion(ctx.db),
    getRotationState(ctx.db),
    listServerKeysForAccount(ctx.db, account.id),
  ]);

  const body: KeysResponse = {
    keyVersion,
    rotationState,
    keySuite: KEY_SUITE,
    encPrivateKey: account.encPrivateKey,
    seals: rows.map((row) => ({
      keyVersion: row.keyVersion,
      sealedKey: row.sealedKey,
    })),
  };
  return jsonResponse(body);
}

/* -------------------------------------------------------------------------- */
/* GET /api/keys/pending                                                      */
/* -------------------------------------------------------------------------- */

export async function getKeysPending(ctx: AuthContext): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const limited = await enforce(
    ctx,
    RATE_LIMITS.keysRead,
    accountSubject(authenticated.value.account.id),
  );
  if (limited !== null) {
    return limited;
  }

  const [keyVersion, members, sealRows] = await Promise.all([
    getServerKeyVersion(ctx.db),
    listActiveKeyMembers(ctx.db),
    listActiveAccountSealVersions(ctx.db),
  ]);

  // Candidate versions are exactly those an active member holds. A version
  // nobody holds cannot be granted, so it is never listed.
  const candidateVersions = [
    ...new Set(sealRows.map((row) => row.keyVersion)),
  ].sort((left, right) => left - right);

  const heldByAccount = new Map<number, Set<number>>();
  for (const row of sealRows) {
    const held = heldByAccount.get(row.accountId) ?? new Set<number>();
    held.add(row.keyVersion);
    heldByAccount.set(row.accountId, held);
  }

  const pending: PendingMember[] = members.map((member) => {
    const held = heldByAccount.get(member.id) ?? new Set<number>();
    return {
      id: member.id,
      publicKey: member.publicKey,
      keySuite: member.keySuite,
      missingVersions: candidateVersions.filter(
        (version) => !held.has(version),
      ),
    };
  });

  const body: KeysPendingResponse = { keyVersion, members: pending };
  return jsonResponse(body);
}

/* -------------------------------------------------------------------------- */
/* POST /api/keys                                                             */
/* -------------------------------------------------------------------------- */

export async function postKeys(
  ctx: AuthContext,
  body: GrantKeysBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const caller = authenticated.value.account;
  const limited = await enforce(
    ctx,
    RATE_LIMITS.keysGrant,
    accountSubject(caller.id),
  );
  if (limited !== null) {
    return limited;
  }

  if (hasUnsupportedSealSuite(body.seals)) {
    return unsupportedSuite();
  }

  const targetError = await validateTargets(
    ctx,
    body.seals.map((seal) => seal.accountId),
  );
  if (targetError !== null) {
    return targetError;
  }

  // A member may only write a version it already holds. The server cannot tell
  // whether sealed bytes are real, but it can stop a member who never received
  // a version from inventing one and reporting it as granted.
  const versions = [...new Set(body.seals.map((seal) => seal.keyVersion))];
  for (const keyVersion of versions) {
    if ((await getServerKey(ctx.db, caller.id, keyVersion)) === null) {
      return forbidden();
    }
  }

  const currentVersion = await getServerKeyVersion(ctx.db);
  const createdAt = ctx.now.toISOString();
  const inputs: CreateServerKeyInput[] = body.seals.map((seal) => ({
    accountId: seal.accountId,
    keyVersion: seal.keyVersion,
    sealedKey: seal.sealedKey,
    createdAt,
  }));

  const result = await grantServerKeys(ctx.db, inputs, currentVersion);
  const response: GrantSealsResponse = {
    written: result.written,
    skipped: result.skipped,
  };
  return jsonResponse(response, 201);
}

/* -------------------------------------------------------------------------- */
/* POST /api/keys/rotate                                                      */
/* -------------------------------------------------------------------------- */

export async function postKeysRotate(
  ctx: AuthContext,
  body: RotateKeysBody,
): Promise<Response> {
  const authenticated = await requireSession(ctx);
  if (!authenticated.ok) {
    return authenticated.response;
  }

  const caller = authenticated.value.account;
  const limited = await enforce(
    ctx,
    RATE_LIMITS.keysRotate,
    accountSubject(caller.id),
  );
  if (limited !== null) {
    return limited;
  }

  if (!body.seals.some((seal) => seal.accountId === caller.id)) {
    return badRequest();
  }

  if (hasUnsupportedSealSuite(body.seals)) {
    return unsupportedSuite();
  }

  const currentVersion = await getServerKeyVersion(ctx.db);
  if (body.fromVersion === 0) {
    // Bootstrap has no seal to prove possession, so only an active admin may
    // claim version 1, and only while no server key exists yet.
    if (currentVersion !== 0) {
      return conflict();
    }
    if (caller.role !== 'admin') {
      return forbidden();
    }
  } else {
    if (currentVersion !== body.fromVersion) {
      return conflict();
    }
    if ((await getServerKey(ctx.db, caller.id, body.fromVersion)) === null) {
      return forbidden();
    }
  }

  const targetError = await validateTargets(
    ctx,
    body.seals.map((seal) => seal.accountId),
  );
  if (targetError !== null) {
    return targetError;
  }

  const createdAt = ctx.now.toISOString();
  const won = await rotateServerKeysBatch(ctx.db, {
    fromVersion: body.fromVersion,
    toVersion: body.toVersion,
    seals: body.seals.map((seal) => ({
      accountId: seal.accountId,
      keyVersion: body.toVersion,
      sealedKey: seal.sealedKey,
      createdAt,
    })),
  });
  if (!won) {
    return conflict();
  }

  const response: RotateKeysResponse = {
    keyVersion: body.toVersion,
    rotationState: await getRotationState(ctx.db),
  };
  return jsonResponse(response);
}
