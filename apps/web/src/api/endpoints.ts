// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  ChannelsResponse,
  CreateChannelRequest,
  CreateChannelResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  GrantSeal,
  GrantSealsResponse,
  InvitesResponse,
  KeysPendingResponse,
  KeysResponse,
  MediaKind,
  MediaUploadResponse,
  PatchChannelRequest,
  PushSubscribeRequest,
  PushUnsubscribeRequest,
  RotateKeysResponse,
  RotateSeal,
  SendMessageRequest,
  SendMessageResponse,
  SyncResponse,
} from '@bothy/shared';
import {
  ApiClientError,
  deleteJson,
  deleteNoBody,
  getBlob,
  getJson,
  patchJson,
  postBytes,
  postJson,
} from './transport';
import type { RequestOptions } from './transport';
import {
  auditLimitInput,
  auditResponse,
  auditSearchInput,
  channelIdInput,
  channelsResponse,
  createChannelInput,
  createChannelResponse,
  createInviteInput,
  createInviteResponse,
  grantKeysInput,
  grantSealsResponse,
  inviteIdInput,
  inviteValidateInput,
  inviteValidateResponse,
  invitesResponse,
  keysPendingResponse,
  keysResponse,
  loginPasswordInput,
  loginPasswordResponse,
  loginTotpInput,
  loginTotpResponse,
  MAX_MEDIA_BLOB_BYTES,
  mediaIdInput,
  mediaKindInput,
  mediaUploadResponse,
  memberIdInput,
  memberResetResponse,
  memberRoleInput,
  membersResponse,
  patchChannelInput,
  pushSubscribeInput,
  pushUnsubscribeInput,
  registerInput,
  resetInput,
  resetValidateInput,
  resetValidateResponse,
  rotateKeysInput,
  rotateKeysResponse,
  saltResponse,
  sendMessageInput,
  sendMessageResponse,
  sessionResponse,
  setupAccountInput,
  setupAccountResponse,
  setupStatusResponse,
  setupTokenInput,
  syncLimitInput,
  syncResponse,
  syncSinceInput,
  totpCodeInput,
  usernameInput,
} from './schemas';
import type {
  AccountMaterial,
  AccountRole,
  AuditResponse,
  MemberResetResponse,
  MemberSummary,
  PublicAccount,
} from './schemas';

export type {
  AccountMaterial,
  AccountRole,
  AuditEntry,
  AuditResponse,
  MemberResetResponse,
  MemberSummary,
  PublicAccount,
} from './schemas';

/**
 * Invalid caller-supplied input. Thrown before any fetch, so a malformed salt
 * or key bundle never reaches the network. The message never echoes a value.
 */
export class EndpointValidationError extends Error {
  constructor() {
    super('Invalid request input');
    this.name = 'EndpointValidationError';
  }
}

/** Structural view of a zod schema, so helpers do not depend on zod internals. */
interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

function parseInput<T>(schema: Schema<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new EndpointValidationError();
  }
  return parsed.data;
}

function parseResponse<T>(schema: Schema<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiClientError('invalid_response');
  }
  return parsed.data;
}

async function getParsed<T>(path: string, schema: Schema<T>): Promise<T> {
  return parseResponse(schema, await getJson(path));
}

async function postParsed<T>(
  path: string,
  body: unknown,
  schema: Schema<T>,
  options?: RequestOptions,
): Promise<T> {
  return parseResponse(schema, await postJson(path, body, options));
}

/* -------------------------------------------------------------------------- */
/* Setup, join, login                                                         */
/* -------------------------------------------------------------------------- */

export async function getSetupStatus(): Promise<{ required: boolean }> {
  return getParsed('/api/setup', setupStatusResponse);
}

export async function getSalt(username: string): Promise<{ salt: string }> {
  const valid = parseInput(usernameInput, username);
  return getParsed(
    `/api/accounts/salt?username=${encodeURIComponent(valid)}`,
    saltResponse,
  );
}

export async function postSetupAccount(
  input: AccountMaterial & { username: string },
  setupToken: string,
): Promise<PublicAccount> {
  const body = parseInput(setupAccountInput, input);
  const token = parseInput(setupTokenInput, setupToken);
  return postParsed('/api/setup/account', body, setupAccountResponse, {
    headers: { 'X-Setup-Token': token },
  });
}

export async function postRegister(
  input: AccountMaterial & { username: string; inviteCode: string },
): Promise<PublicAccount> {
  const body = parseInput(registerInput, input);
  return postParsed('/api/register', body, setupAccountResponse);
}

export async function postInviteValidate(
  code: string,
): Promise<{ valid: true; expiresAt: string }> {
  const body = parseInput(inviteValidateInput, { code });
  return postParsed('/api/invites/validate', body, inviteValidateResponse);
}

export async function createInvite(
  input: CreateInviteRequest,
  totpCode: string,
): Promise<CreateInviteResponse> {
  const body = parseInput(createInviteInput, input);
  const code = parseInput(totpCodeInput, totpCode);
  return postParsed('/api/invites', body, createInviteResponse, {
    headers: { 'X-TOTP-Code': code },
  });
}

/** Lists invites for an admin. Codes are never returned by this route. */
export async function getInvites(): Promise<InvitesResponse> {
  return getParsed('/api/invites', invitesResponse);
}

/** Revokes an unused invite. The route takes no request body. */
export async function deleteInvite(id: string): Promise<void> {
  const inviteId = parseInput(inviteIdInput, id);
  await deleteNoBody(`/api/invites/${inviteId}`);
}

export async function postLoginPassword(
  username: string,
  authKey: string,
): Promise<{ pendingToken: string; totpRequired: true }> {
  const body = parseInput(loginPasswordInput, { username, authKey });
  return postParsed('/api/login/password', body, loginPasswordResponse);
}

export async function postLoginTotp(
  pendingToken: string,
  code: string,
): Promise<{ account: PublicAccount }> {
  const body = parseInput(loginTotpInput, { pendingToken, code });
  return postParsed('/api/login/totp', body, loginTotpResponse);
}

export async function postLogout(): Promise<void> {
  await postJson('/api/logout', {});
}

export async function getSession(): Promise<{ account: PublicAccount }> {
  return getParsed('/api/session', sessionResponse);
}

export async function getMembers(): Promise<{ members: MemberSummary[] }> {
  return getParsed('/api/members', membersResponse);
}

/** Changes one member's role. Admin step-up requires a fresh authenticator code. */
export async function patchMemberRole(
  id: number,
  role: AccountRole,
  totpCode: string,
): Promise<void> {
  const memberId = parseInput(memberIdInput, id);
  const body = parseInput(memberRoleInput, { role });
  const code = parseInput(totpCodeInput, totpCode);
  await patchJson(`/api/members/${memberId}`, body, {
    headers: { 'X-TOTP-Code': code },
  });
}

/** Disables one member's account. The route takes no request body. */
export async function deleteMember(
  id: number,
  totpCode: string,
): Promise<void> {
  const memberId = parseInput(memberIdInput, id);
  const code = parseInput(totpCodeInput, totpCode);
  await deleteNoBody(`/api/members/${memberId}`, {
    headers: { 'X-TOTP-Code': code },
  });
}

/**
 * Creates a one-time password-reset link for a member. The URL is returned
 * once by the server and must never be stored or logged by the client.
 */
export async function createMemberReset(
  id: number,
  totpCode: string,
): Promise<MemberResetResponse> {
  const memberId = parseInput(memberIdInput, id);
  const code = parseInput(totpCodeInput, totpCode);
  const payload = await postJson(
    `/api/members/${memberId}/reset`,
    {},
    { headers: { 'X-TOTP-Code': code } },
  );
  return parseResponse(memberResetResponse, payload);
}

/** Reads the admin audit trail, newest first. It contains no codes or links. */
export async function getAudit(
  limit = 100,
  query = '',
): Promise<AuditResponse> {
  const validLimit = parseInput(auditLimitInput, limit);
  const trimmed = typeof query === 'string' ? query.trim() : query;
  const search =
    trimmed === '' ? '' : parseInput(auditSearchInput, query);
  const suffix = search === '' ? '' : `&q=${encodeURIComponent(search)}`;
  return getParsed(`/api/audit?limit=${validLimit}${suffix}`, auditResponse);
}

/* -------------------------------------------------------------------------- */
/* Channels                                                                   */
/* -------------------------------------------------------------------------- */

export async function getChannels(): Promise<ChannelsResponse> {
  return getParsed('/api/channels', channelsResponse);
}

export async function createChannel(
  input: CreateChannelRequest,
): Promise<CreateChannelResponse> {
  const body = parseInput(createChannelInput, input);
  return postParsed('/api/channels', body, createChannelResponse);
}

export async function patchChannel(
  id: number,
  input: PatchChannelRequest,
): Promise<void> {
  const channelId = parseInput(channelIdInput, id);
  const body = parseInput(patchChannelInput, input);
  await patchJson(`/api/channels/${channelId}`, body);
}

/* -------------------------------------------------------------------------- */
/* Keys                                                                       */
/* -------------------------------------------------------------------------- */

export async function getKeys(): Promise<KeysResponse> {
  return getParsed('/api/keys', keysResponse);
}

export async function getKeysPending(): Promise<KeysPendingResponse> {
  return getParsed('/api/keys/pending', keysPendingResponse);
}

export async function grantKeys(
  seals: readonly GrantSeal[],
): Promise<GrantSealsResponse> {
  const body = parseInput(grantKeysInput, { seals });
  return postParsed('/api/keys', body, grantSealsResponse);
}

export async function rotateKeys(
  fromVersion: number,
  toVersion: number,
  seals: readonly RotateSeal[],
): Promise<RotateKeysResponse> {
  const body = parseInput(rotateKeysInput, { fromVersion, toVersion, seals });
  return postParsed('/api/keys/rotate', body, rotateKeysResponse);
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                   */
/* -------------------------------------------------------------------------- */

export async function sendMessage(
  input: SendMessageRequest,
): Promise<SendMessageResponse> {
  const body = parseInput(sendMessageInput, input);
  return postParsed('/api/messages', body, sendMessageResponse);
}

/* -------------------------------------------------------------------------- */
/* Sync                                                                       */
/* -------------------------------------------------------------------------- */

export async function getSync(since?: number, limit?: number): Promise<SyncResponse> {
  const params = new URLSearchParams();

  if (since !== undefined) {
    params.set('since', String(parseInput(syncSinceInput, since)));
  }
  if (limit !== undefined) {
    params.set('limit', String(parseInput(syncLimitInput, limit)));
  }

  const query = params.toString();
  return getParsed(query.length > 0 ? `/api/sync?${query}` : '/api/sync', syncResponse);
}

/* -------------------------------------------------------------------------- */
/* Media                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Uploads one already-encrypted `0x01` blob. The caller owns the per-file key
 * and puts it in the message envelope; the server only stores opaque bytes.
 */
export async function uploadMedia(
  kind: MediaKind,
  bytes: Uint8Array,
): Promise<MediaUploadResponse> {
  const validKind = parseInput(mediaKindInput, kind);
  if (bytes.length === 0 || bytes.length > MAX_MEDIA_BLOB_BYTES) {
    throw new EndpointValidationError();
  }

  return parseResponse(
    mediaUploadResponse,
    await postBytes(`/api/media?kind=${validKind}`, bytes),
  );
}

/** Downloads one encrypted media blob. Decryption happens on the device. */
export async function getMediaBlob(id: string): Promise<Blob> {
  const validId = parseInput(mediaIdInput, id);
  return getBlob(`/api/media/${validId}`);
}

/* -------------------------------------------------------------------------- */
/* Push                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Stores the browser subscription. The route returns 201 and the body is not
 * needed by the client, so only success or failure matters here.
 */
export async function postPushSubscribe(
  input: PushSubscribeRequest,
): Promise<void> {
  const body = parseInput(pushSubscribeInput, input);
  await postJson('/api/push/subscribe', body);
}

/** Removes one browser subscription for the signed-in account. */
export async function deletePushSubscribe(
  input: PushUnsubscribeRequest,
): Promise<void> {
  const body = parseInput(pushUnsubscribeInput, input);
  await deleteJson('/api/push/subscribe', body);
}

/* -------------------------------------------------------------------------- */
/* Password reset                                                             */
/* -------------------------------------------------------------------------- */

export async function postResetValidate(
  token: string,
): Promise<{ valid: true; username: string; expiresAt: string }> {
  const body = parseInput(resetValidateInput, { token });
  return postParsed('/api/reset/validate', body, resetValidateResponse);
}

export async function postReset(input: AccountMaterial & { token: string }): Promise<void> {
  const body = parseInput(resetInput, input);
  await postJson('/api/reset', body);
}
