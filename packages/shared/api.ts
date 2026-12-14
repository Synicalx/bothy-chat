// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { GifProvider, KeySuite } from './config';

/**
 * Every public API error code, in contract order.
 */
export const API_ERROR_CODES = [
  'bad_request',
  'unsupported_suite',
  'unauthorized',
  'invalid_credentials',
  'pending_expired',
  'forbidden',
  'not_enabled',
  'role_required',
  'totp_required',
  'invite_invalid',
  'reset_invalid',
  'not_found',
  'method_not_allowed',
  'conflict',
  'last_admin',
  'channel_archived',
  'key_rotation_required',
  'payload_too_large',
  'unsupported_media_type',
  'rate_limited',
  'setup_closed',
  'internal',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiError {
  readonly code: ApiErrorCode;
  readonly message: string;
}

export interface ApiErrorResponse {
  readonly error: ApiError;
}

/** GET /api/health */
export interface HealthResponse {
  readonly ok: true;
}

/** GET /api/config */
export interface PublicConfig {
  readonly serverName: string;
  readonly setupRequired: boolean;
  readonly gifEnabled: boolean;
  /**
   * Present only when the GIF picker is enabled. The provider key is a public
   * client key by design; the browser calls the provider directly.
   */
  readonly gifProvider?: GifProvider;
  readonly gifClientKey?: string;
  readonly pushEnabled: boolean;
  /** Present only when pushEnabled is true. */
  readonly vapidPublicKey?: string;
  /** True while at least one unused, unexpired, unrevoked invite exists. */
  readonly joinEnabled: boolean;
  readonly selfPasswordChangeEnabled: boolean;
  readonly keySuite: KeySuite;
}

/* -------------------------------------------------------------------------- */
/* Keys                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The three server key lifecycle states. `pending` means a member was removed
 * and sends are blocked until a client claims the next version; `granting`
 * means a newer version exists but some active member still lacks a seal.
 */
export const ROTATION_STATES = ['idle', 'pending', 'granting'] as const;
export type RotationState = (typeof ROTATION_STATES)[number];

/** One server key version sealed to the calling account. */
export interface KeySeal {
  readonly keyVersion: number;
  readonly sealedKey: string;
}

/** GET /api/keys */
export interface KeysResponse {
  readonly keyVersion: number;
  readonly rotationState: RotationState;
  readonly keySuite: KeySuite;
  readonly encPrivateKey: string;
  /** Empty for a new member until an open member grants the versions it holds. */
  readonly seals: readonly KeySeal[];
}

/** One active member and the versions it has not been granted yet. */
export interface PendingMember {
  readonly id: number;
  readonly publicKey: string;
  readonly keySuite: KeySuite;
  readonly missingVersions: readonly number[];
}

/** GET /api/keys/pending */
export interface KeysPendingResponse {
  readonly keyVersion: number;
  readonly members: readonly PendingMember[];
}

/** One seal in a POST /api/keys grant batch. */
export interface GrantSeal {
  readonly accountId: number;
  readonly keyVersion: number;
  readonly sealedKey: string;
}

/** POST /api/keys request body. */
export interface GrantKeysRequest {
  readonly seals: readonly GrantSeal[];
}

/** POST /api/keys */
export interface GrantSealsResponse {
  readonly written: number;
  readonly skipped: number;
}

/** One seal in a POST /api/keys/rotate batch. Key version is implied. */
export interface RotateSeal {
  readonly accountId: number;
  readonly sealedKey: string;
}

/** POST /api/keys/rotate request body. */
export interface RotateKeysRequest {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly seals: readonly RotateSeal[];
}

/** POST /api/keys/rotate */
export interface RotateKeysResponse {
  readonly keyVersion: number;
  readonly rotationState: RotationState;
}

/* -------------------------------------------------------------------------- */
/* Channels                                                                   */
/* -------------------------------------------------------------------------- */

/** One channel row from GET /api/channels. Archived channels are included. */
export interface ChannelSummary {
  readonly id: number;
  readonly name: string;
  readonly topic: string | null;
  readonly position: number;
  readonly archivedAt: string | null;
}

/** GET /api/channels */
export interface ChannelsResponse {
  readonly channels: readonly ChannelSummary[];
}

/** POST /api/channels */
export interface CreateChannelRequest {
  readonly name: string;
  readonly topic?: string | null;
}

/** POST /api/channels */
export interface CreateChannelResponse {
  readonly id: number;
  readonly name: string;
}

/** PATCH /api/channels/:id. Any subset of fields may be sent. */
export interface PatchChannelRequest {
  readonly name?: string;
  readonly topic?: string | null;
  readonly position?: number;
  readonly archived?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                   */
/* -------------------------------------------------------------------------- */

/** POST /api/messages. The server stamps sender_id from the session. */
export interface SendMessageRequest {
  readonly id: string;
  readonly channelId: number;
  readonly keyVersion: number;
  /** Base64 of the `0x01` blob. Max 64KB decoded. */
  readonly ciphertext: string;
}

/** POST /api/messages. Idempotent on `id`. */
export interface SendMessageResponse {
  readonly seq: number;
  readonly createdAt: string;
  readonly keyVersion: number;
}

/* -------------------------------------------------------------------------- */
/* Sync                                                                       */
/* -------------------------------------------------------------------------- */

/** One message row returned by GET /api/sync. */
export interface SyncMessage {
  readonly seq: number;
  readonly id: string;
  readonly channelId: number;
  readonly senderId: number;
  readonly keyVersion: number;
  readonly ciphertext: string;
  readonly createdAt: string;
}

/** GET /api/sync */
export interface SyncResponse {
  readonly messages: readonly SyncMessage[];
  readonly hasMore: boolean;
  readonly configVersion: number;
  readonly keyVersion: number;
  readonly rotationState: RotationState;
  readonly grantsPending: boolean;
}

/* -------------------------------------------------------------------------- */
/* Invites                                                                    */
/* -------------------------------------------------------------------------- */

/** One invite row from GET /api/invites. Never includes the code. */
export interface InviteSummary {
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly usedBy: number | null;
  readonly revokedAt: string | null;
}

/** GET /api/invites */
export interface InvitesResponse {
  readonly invites: readonly InviteSummary[];
}

/** POST /api/invites */
export interface CreateInviteRequest {
  /** 1..INVITE_MAX_HOURS; defaults to INVITE_TTL_HOURS. */
  readonly expiresInHours?: number;
}

/** POST /api/invites. The code is returned once and never stored. */
export interface CreateInviteResponse {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: string;
}

/* -------------------------------------------------------------------------- */
/* Media                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Upload kinds accepted by `POST /api/media`. The server stores the kind as
 * metadata only; it never inspects or guesses a MIME type.
 */
export const MEDIA_KINDS = ['image', 'thumb', 'video', 'avatar', 'gif'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** POST /api/media */
export interface MediaUploadResponse {
  readonly id: string;
  /** Ciphertext byte length, echoed back for the envelope. */
  readonly bytes: number;
}

/* -------------------------------------------------------------------------- */
/* Push                                                                       */
/* -------------------------------------------------------------------------- */

/** The browser-generated Web Push subscription key pair. */
export interface PushSubscriptionKeys {
  readonly p256dh: string;
  readonly auth: string;
}

/** POST /api/push/subscribe */
export interface PushSubscribeRequest {
  readonly endpoint: string;
  readonly keys: PushSubscriptionKeys;
}

/** DELETE /api/push/subscribe */
export interface PushUnsubscribeRequest {
  readonly endpoint: string;
}
