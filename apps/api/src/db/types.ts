import type { KeySuite } from '@bothy/shared/config';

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

export const ROTATION_STATES = ['idle', 'pending', 'granting'] as const;
export type RotationState = (typeof ROTATION_STATES)[number];

export const MEDIA_KINDS = ['image', 'thumb', 'video', 'avatar', 'gif'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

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
