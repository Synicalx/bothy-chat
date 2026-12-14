// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { KeySuite } from '@bothy/shared/config';
import { ROTATION_STATES, type RotationState } from '@bothy/shared';
import { MEDIA_KINDS, type MediaKind } from '@bothy/shared';

export { ROTATION_STATES };
export type { RotationState };

/**
 * Row shapes and narrow input types for the M1 D1 query layer.
 *
 * Every row interface uses the camelCase names produced by the SQL aliases in
 * the query modules, so results can be typed without casting. Columns that are
 * INTEGER booleans stay `number` here because that is exactly what SQLite
 * returns; callers compare against 0/1 rather than pretending it is a boolean.
 */

export const ACCOUNT_ROLES = ['admin', 'member'] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export { MEDIA_KINDS };
export type { MediaKind };

/** Actions recorded by the admin audit trail. */
export type AdminAuditAction =
  | 'invite.create'
  | 'invite.revoke'
  | 'member.role'
  | 'member.remove'
  | 'member.reset'
  | 'channel.create'
  | 'channel.patch';

/* -------------------------------------------------------------------------- */
/* accounts                                                                   */
/* -------------------------------------------------------------------------- */

export interface AccountRow {
  readonly id: number;
  readonly username: string;
  readonly role: AccountRole;
  readonly status: AccountStatus;
  readonly salt: string;
  readonly authKeyHash: string;
  readonly keySuite: KeySuite;
  readonly publicKey: string;
  readonly encPrivateKey: string;
  readonly totpSecretEnc: string;
  readonly totpEnabled: number;
  readonly totpLastStep: number | null;
  readonly avatarMediaId: string | null;
  readonly createdAt: string;
  readonly passwordChangedAt: string | null;
}

export interface CreateAccountInput {
  readonly username: string;
  readonly role?: AccountRole;
  readonly status?: AccountStatus;
  readonly salt: string;
  readonly authKeyHash: string;
  readonly keySuite: KeySuite;
  readonly publicKey: string;
  readonly encPrivateKey: string;
  readonly totpSecretEnc: string;
  readonly totpEnabled?: number;
  readonly totpLastStep?: number | null;
  readonly avatarMediaId?: string | null;
  readonly createdAt: string;
  readonly passwordChangedAt?: string | null;
}

export interface ListAccountsOptions {
  readonly status?: AccountStatus;
  readonly limit?: number;
}

export interface UpdateAccountPasswordInput {
  readonly salt: string;
  readonly authKeyHash: string;
  readonly passwordChangedAt: string | null;
}

export interface UpdateAccountTotpInput {
  readonly totpSecretEnc: string;
  readonly totpEnabled: number;
  readonly totpLastStep: number | null;
}

/* -------------------------------------------------------------------------- */
/* channels                                                                   */
/* -------------------------------------------------------------------------- */

export interface ChannelRow {
  readonly id: number;
  readonly name: string;
  readonly topic: string | null;
  readonly position: number;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface CreateChannelInput {
  readonly name: string;
  readonly topic?: string | null;
  readonly position: number;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpdateChannelInput {
  readonly name?: string;
  readonly topic?: string | null;
  readonly position?: number;
  /** `undefined` leaves the archive state alone; null clears it. */
  readonly archivedAt?: string | null;
  readonly updatedAt: string;
}

export interface ListChannelsOptions {
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

/* -------------------------------------------------------------------------- */
/* messages                                                                   */
/* -------------------------------------------------------------------------- */

export interface MessageRow {
  readonly seq: number;
  readonly id: string;
  readonly channelId: number;
  readonly senderId: number;
  readonly keyVersion: number;
  readonly ciphertext: ArrayBuffer;
  readonly createdAt: string;
}

export interface CreateMessageInput {
  readonly id: string;
  readonly channelId: number;
  readonly senderId: number;
  readonly keyVersion: number;
  readonly ciphertext: ArrayBuffer;
  readonly createdAt: string;
}

export interface ListMessagesOptions {
  readonly channelId?: number;
  readonly limit?: number;
}

/* -------------------------------------------------------------------------- */
/* server_keys                                                                */
/* -------------------------------------------------------------------------- */

export interface ServerKeyRow {
  readonly accountId: number;
  readonly keyVersion: number;
  readonly sealedKey: string;
  readonly createdAt: string;
}

export interface CreateServerKeyInput {
  readonly accountId: number;
  readonly keyVersion: number;
  readonly sealedKey: string;
  readonly createdAt: string;
}

export interface AccountServerKeyGap {
  readonly accountId: number;
  readonly username: string;
}

export interface ServerKeyVersionRow {
  readonly keyVersion: number;
}

export interface RotateServerKeyVersionInput {
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly rotationState: RotationState;
}

/** An active member with the public key a granter needs to seal to. */
export interface ActiveKeyMember {
  readonly id: number;
  readonly publicKey: string;
  readonly keySuite: KeySuite;
}

/** A seal row reduced to its account and version, used to compute grants. */
export interface ActiveAccountSealVersion {
  readonly accountId: number;
  readonly keyVersion: number;
}

/** Minimal account row used to validate seal targets. */
export interface AccountKeyTarget {
  readonly id: number;
  readonly keySuite: KeySuite;
  readonly status: AccountStatus;
}

/** Result of one grant batch: written plus skipped equals the seal count. */
export interface GrantServerKeysResult {
  readonly written: number;
  readonly skipped: number;
}

export interface RotateServerKeysBatchInput {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly seals: readonly CreateServerKeyInput[];
}

/* -------------------------------------------------------------------------- */
/* invites                                                                    */
/* -------------------------------------------------------------------------- */

export interface InviteRow {
  readonly id: string;
  readonly codeHash: string;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly usedBy: number | null;
  readonly usedAt: string | null;
  readonly revokedAt: string | null;
}

export interface CreateInviteInput {
  readonly id: string;
  readonly codeHash: string;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ListInvitesOptions {
  readonly limit?: number;
}

/* -------------------------------------------------------------------------- */
/* settings                                                                   */
/* -------------------------------------------------------------------------- */

export interface SettingRow {
  readonly key: string;
  readonly value: string;
}

export interface ServerState {
  readonly keyVersion: number;
  readonly rotationState: RotationState;
  readonly createdAt: string | null;
  readonly configVersion: number;
}

export interface InitializeServerStateInput {
  readonly createdAt: string;
  readonly keyVersion?: number;
  readonly rotationState?: RotationState;
  readonly configVersion?: number;
}

/* -------------------------------------------------------------------------- */
/* sessions                                                                   */
/* -------------------------------------------------------------------------- */

export interface SessionRow {
  readonly id: string;
  readonly accountId: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
}

export interface CreateSessionInput {
  readonly id: string;
  readonly accountId: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly lastSeenAt: string;
}

/* -------------------------------------------------------------------------- */
/* login_pending                                                              */
/* -------------------------------------------------------------------------- */

export interface LoginPendingRow {
  readonly id: string;
  readonly accountId: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly totpAttempts: number;
  readonly usedAt: string | null;
}

export interface CreateLoginPendingInput {
  readonly id: string;
  readonly accountId: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

/* -------------------------------------------------------------------------- */
/* password_resets                                                            */
/* -------------------------------------------------------------------------- */

export interface PasswordResetRow {
  readonly id: string;
  readonly accountId: number;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly usedAt: string | null;
}

export interface CreatePasswordResetInput {
  readonly id: string;
  readonly accountId: number;
  readonly createdBy: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

/* -------------------------------------------------------------------------- */
/* admin_audit                                                                */
/* -------------------------------------------------------------------------- */

export interface AdminAuditRow {
  readonly id: number;
  readonly accountId: number;
  readonly action: AdminAuditAction;
  readonly target: string | null;
  readonly ip: string | null;
  readonly createdAt: string;
}

export interface WriteAdminAuditInput {
  readonly accountId: number;
  readonly action: AdminAuditAction;
  readonly target?: string | null;
  readonly ip?: string | null;
  readonly createdAt: string;
}

export interface ListAdminAuditOptions {
  readonly limit?: number;
  readonly beforeId?: number;
}

/* -------------------------------------------------------------------------- */
/* media                                                                      */
/* -------------------------------------------------------------------------- */

export interface MediaRow {
  readonly id: string;
  readonly accountId: number;
  readonly kind: MediaKind;
  readonly bytes: number;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export interface CreateMediaInput {
  readonly id: string;
  readonly accountId: number;
  readonly kind: MediaKind;
  readonly bytes: number;
  readonly createdAt: string;
}

/* -------------------------------------------------------------------------- */
/* push_subscriptions                                                         */
/* -------------------------------------------------------------------------- */

export interface PushSubscriptionRow {
  readonly id: string;
  readonly accountId: number;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly createdAt: string;
}

export interface CreatePushSubscriptionInput {
  readonly id: string;
  readonly accountId: number;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly createdAt: string;
}

/* -------------------------------------------------------------------------- */
/* rate_limits                                                                */
/* -------------------------------------------------------------------------- */

export interface RateLimitRow {
  readonly scope: string;
  readonly key: string;
  readonly count: number;
  readonly windowStart: string;
  readonly blockedUntil: string | null;
}

export interface ConsumeRateLimitInput {
  readonly scope: string;
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
  readonly now: Date | string;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly count: number;
  readonly windowStart: string;
  readonly blockedUntil: string | null;
}

export interface BlockRateLimitInput {
  readonly scope: string;
  readonly key: string;
  readonly blockedUntil: string;
  readonly now: Date | string;
}
