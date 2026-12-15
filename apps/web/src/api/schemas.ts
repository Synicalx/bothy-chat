// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type {
  ChannelSummary,
  ChannelsResponse,
  CreateChannelResponse,
  CreateInviteResponse,
  GrantSealsResponse,
  InvitesResponse,
  InviteSummary,
  KeysPendingResponse,
  KeysResponse,
  MediaUploadResponse,
  RotateKeysResponse,
  SendMessageResponse,
  SyncResponse,
} from '@bothy/shared';
import { MEDIA_KINDS, ROTATION_STATES } from '@bothy/shared';
import {
  AUDIT_ENTRIES_MAX,
  AUDIT_SEARCH_MAX_LENGTH,
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_NAME_MIN_LENGTH,
  CHANNEL_TOPIC_MAX_LENGTH,
  INVITE_MAX_HOURS,
  INVITE_MIN_HOURS,
  KEY_SUITE,
  MAX_MESSAGE_CIPHERTEXT_BYTES,
  MAX_SEALS_PER_REQUEST,
  MAX_UPLOAD_BYTES,
  MEDIA_FRAMING_BYTES,
  PAGE_SIZE,
  PUSH_ENDPOINT_MAX_LENGTH,
  TOTP_DIGITS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@bothy/shared/config';
import {
  BLOB_VERSION,
  HYBRID_PUBLIC_KEY_BYTES,
  NONCE_BYTES,
  SEAL_BYTES,
  SEAL_SUITE_XWING_V1,
  SEAL_VERSION,
  TAG_BYTES,
  WRAPPED_PRIVATE_KEY_BYTES,
  base64ToBytes,
  decodeBase32,
} from '@bothy/shared/crypto';
import { z } from 'zod';

/**
 * Request and response schemas for the auth and key routes the M3 client uses.
 *
 * Request schemas validate every byte length before a fetch happens, matching
 * the Worker's own zod rules. Response schemas are strict: an unknown field is
 * drift and becomes `invalid_response` rather than silently ignored.
 */

export const SALT_BYTES = 16;
export const AUTH_KEY_BYTES = 32;

export type AccountRole = 'admin' | 'member';
export type MemberStatus = 'active' | 'disabled';

/** The fields every setup, register, and reset submission carries. */
export interface AccountMaterial {
  readonly salt: string;
  readonly authKey: string;
  readonly publicKey: string;
  readonly encPrivateKey: string;
  readonly totpSecret: string;
  readonly totpCode: string;
}

/**
 * Setup and register responses omit the avatar. Session and login responses
 * include it, so the field is optional rather than required here.
 */
export interface PublicAccount {
  readonly id: number;
  readonly username: string;
  readonly role: AccountRole;
  readonly avatarMediaId?: string | null;
}

export interface MemberSummary {
  readonly id: number;
  readonly username: string;
  readonly role: AccountRole;
  readonly avatarMediaId: string | null;
  readonly status: MemberStatus;
}

/** The one-time link an admin hands to a member who needs a new password. */
export interface MemberResetResponse {
  readonly url: string;
  readonly expiresAt: string;
}

/** One admin audit row. It never carries codes, tokens, URLs, or request data. */
export interface AuditEntry {
  readonly id: number;
  readonly actor: string;
  readonly action: string;
  readonly target: string | null;
  readonly createdAt: string;
}

export interface AuditResponse {
  readonly entries: AuditEntry[];
}

/* -------------------------------------------------------------------------- */
/* Shared primitives                                                          */
/* -------------------------------------------------------------------------- */

const SAFE_MAX = Number.MAX_SAFE_INTEGER;

const safePositive = z.number().int().min(1).max(SAFE_MAX);
const safeNonNegative = z.number().int().min(0).max(SAFE_MAX);

const accountRoleSchema = z.enum(['admin', 'member']);
const memberStatusSchema = z.enum(['active', 'disabled']);
const rotationStateSchema = z.enum(ROTATION_STATES);
const keySuiteSchema = z.literal(KEY_SUITE);

function isBase64Bytes(value: string, length: number): boolean {
  const bytes = base64ToBytes(value);
  return bytes !== null && bytes.length === length;
}

function isVersionedBlob(value: string, length: number, version: number): boolean {
  const bytes = base64ToBytes(value);
  return bytes !== null && bytes.length === length && bytes[0] === version;
}

function isSealBlob(value: string): boolean {
  const bytes = base64ToBytes(value);
  return (
    bytes !== null &&
    bytes.length === SEAL_BYTES &&
    bytes[0] === SEAL_VERSION &&
    bytes[1] === SEAL_SUITE_XWING_V1
  );
}

export const usernameInput = z
  .string()
  .regex(
    new RegExp(`^[a-z0-9_-]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`),
    { message: 'Username must be lowercase letters, digits, underscore, or dash' },
  );

export const inviteCodeInput = z.string().min(1).max(256);
export const setupTokenInput = z.string().min(1).max(256);
export const resetTokenInput = z.string().min(1).max(256);

export const saltInput = z
  .string()
  .refine((value) => isBase64Bytes(value, SALT_BYTES), {
    message: 'salt must be 16 base64 bytes',
  });

export const authKeyInput = z
  .string()
  .refine((value) => isBase64Bytes(value, AUTH_KEY_BYTES), {
    message: 'authKey must be 32 base64 bytes',
  });

export const publicKeyInput = z
  .string()
  .refine((value) => isBase64Bytes(value, HYBRID_PUBLIC_KEY_BYTES), {
    message: 'publicKey must be a 1216 byte xwing-v1 bundle',
  });

export const encPrivateKeyInput = z
  .string()
  .refine(
    (value) => isVersionedBlob(value, WRAPPED_PRIVATE_KEY_BYTES, 0x01),
    { message: 'encPrivateKey must be a 2473 byte 0x01 blob' },
  );

export const totpSecretInput = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((value) => {
    const decoded = decodeBase32(value);
    return decoded !== null && decoded.length > 0;
  }, { message: 'totpSecret must be base32' });

export const totpCodeInput = z
  .string()
  .regex(new RegExp(`^\\d{${TOTP_DIGITS}}$`), {
    message: `totpCode must be ${TOTP_DIGITS} digits`,
  });

const accountMaterialShape = {
  salt: saltInput,
  authKey: authKeyInput,
  publicKey: publicKeyInput,
  encPrivateKey: encPrivateKeyInput,
  totpSecret: totpSecretInput,
  totpCode: totpCodeInput,
} as const;

/* -------------------------------------------------------------------------- */
/* Request schemas                                                            */
/* -------------------------------------------------------------------------- */

export const setupAccountInput = z.strictObject({
  username: usernameInput,
  ...accountMaterialShape,
});

export const registerInput = z.strictObject({
  inviteCode: inviteCodeInput,
  username: usernameInput,
  ...accountMaterialShape,
});

export const resetInput = z.strictObject({
  token: resetTokenInput,
  ...accountMaterialShape,
});

export const inviteValidateInput = z.strictObject({
  code: inviteCodeInput,
});

export const inviteIdInput = z.uuid();

export const createInviteInput = z.strictObject({
  expiresInHours: z
    .number()
    .int()
    .min(INVITE_MIN_HOURS)
    .max(INVITE_MAX_HOURS)
    .optional(),
});

export const resetValidateInput = z.strictObject({
  token: resetTokenInput,
});

export const loginPasswordInput = z.strictObject({
  username: usernameInput,
  authKey: authKeyInput,
});

export const loginTotpInput = z.strictObject({
  pendingToken: z.string().min(1).max(256),
  code: totpCodeInput,
});

const sealedKeyInput = z
  .string()
  .refine(isSealBlob, { message: 'sealedKey must be a 1194 byte 0x02 xwing-v1 seal' });

export const grantKeysInput = z.strictObject({
  seals: z
    .array(
      z.strictObject({
        accountId: safePositive,
        keyVersion: safePositive,
        sealedKey: sealedKeyInput,
      }),
    )
    .min(1)
    .max(MAX_SEALS_PER_REQUEST),
});

export const rotateKeysInput = z
  .strictObject({
    fromVersion: safeNonNegative,
    toVersion: safePositive,
    seals: z
      .array(
        z.strictObject({
          accountId: safePositive,
          sealedKey: sealedKeyInput,
        }),
      )
      .min(1)
      .max(MAX_SEALS_PER_REQUEST),
  })
  .refine((value) => value.toVersion === value.fromVersion + 1, {
    message: 'toVersion must be fromVersion + 1',
  });

export const syncSinceInput = safeNonNegative;
export const syncLimitInput = safePositive.max(PAGE_SIZE);

/* -------------------------------------------------------------------------- */
/* Media requests                                                             */
/* -------------------------------------------------------------------------- */

/** Upper bound on one upload: the 10MB blob cap plus its `0x01` framing. */
export const MAX_MEDIA_BLOB_BYTES = MAX_UPLOAD_BYTES + MEDIA_FRAMING_BYTES;

export const mediaKindInput = z.enum(MEDIA_KINDS);
export const mediaIdInput = z.uuid();

/* -------------------------------------------------------------------------- */
/* Push requests                                                              */
/* -------------------------------------------------------------------------- */

/** Push endpoints are browser-issued HTTPS URLs; nothing else is accepted. */
export const pushEndpointInput = z
  .url()
  .max(PUSH_ENDPOINT_MAX_LENGTH)
  .refine((value) => value.startsWith('https://'), {
    message: 'Push endpoint must be HTTPS',
  });

/** Base64url without padding, as produced by the browser subscription. */
export const pushKeyInput = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/, { message: 'Push key must be base64url' });

export const pushSubscribeInput = z.strictObject({
  endpoint: pushEndpointInput,
  keys: z.strictObject({
    p256dh: pushKeyInput,
    auth: pushKeyInput,
  }),
});

export const pushUnsubscribeInput = z.strictObject({
  endpoint: pushEndpointInput,
});

/* -------------------------------------------------------------------------- */
/* Message requests                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The smallest possible `0x01` message blob: version byte, nonce, and tag with
 * an empty plaintext. Length is derived from the shared framing constants, not
 * spelled out here.
 */
const MIN_MESSAGE_CIPHERTEXT_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

/**
 * A send body carries an already-encrypted envelope, so it validates shape and
 * framing only. The bytes are decoded before the fetch, so a malformed or
 * oversized blob never reaches the network.
 */
export const sendMessageInput = z.strictObject({
  id: z.uuid(),
  channelId: safePositive,
  keyVersion: safePositive,
  ciphertext: z.string().refine(
    (value) => {
      const bytes = base64ToBytes(value);
      return (
        bytes !== null &&
        bytes.length >= MIN_MESSAGE_CIPHERTEXT_BYTES &&
        bytes.length <= MAX_MESSAGE_CIPHERTEXT_BYTES &&
        bytes[0] === BLOB_VERSION
      );
    },
    {
      message:
        'ciphertext must be a base64 0x01 blob within the message size limit',
    },
  ),
});

/* -------------------------------------------------------------------------- */
/* Channel requests                                                           */
/* -------------------------------------------------------------------------- */

export const channelIdInput = safePositive;

/**
 * Channel names are normalized exactly like usernames: trim, lowercase, then
 * check the slug shape. The server also stores the normalized form.
 */
export const channelNameInput = z
  .string()
  .trim()
  .toLowerCase()
  .min(CHANNEL_NAME_MIN_LENGTH)
  .max(CHANNEL_NAME_MAX_LENGTH)
  .regex(/^[a-z0-9-]+$/, {
    message: 'Channel name must be lowercase letters, digits, or dashes',
  });

export const channelTopicInput = z
  .string()
  .max(CHANNEL_TOPIC_MAX_LENGTH)
  .nullable();

export const createChannelInput = z.strictObject({
  name: channelNameInput,
  topic: channelTopicInput.optional(),
});

export const patchChannelInput = z
  .strictObject({
    name: channelNameInput.optional(),
    topic: channelTopicInput.optional(),
    position: safeNonNegative.optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one channel field is required',
  });

/* -------------------------------------------------------------------------- */
/* Member and audit requests                                                  */
/* -------------------------------------------------------------------------- */

export const memberIdInput = safePositive;

export const memberRoleInput = z.strictObject({
  role: accountRoleSchema,
});

export const auditLimitInput = z
  .number()
  .int()
  .min(1)
  .max(AUDIT_ENTRIES_MAX);

export const auditSearchInput = z
  .string()
  .trim()
  .min(1)
  .max(AUDIT_SEARCH_MAX_LENGTH);

/* -------------------------------------------------------------------------- */
/* Response schemas                                                           */
/* -------------------------------------------------------------------------- */

export const setupStatusResponse = z.strictObject({
  required: z.boolean(),
}) satisfies z.ZodType<{ readonly required: boolean }>;

export const saltResponse = z.strictObject({
  salt: z.string().min(1),
}) satisfies z.ZodType<{ readonly salt: string }>;

const accountFields = {
  id: safePositive,
  username: z.string().min(1),
  role: accountRoleSchema,
} as const;

export const setupAccountResponse = z.strictObject(
  accountFields,
) satisfies z.ZodType<PublicAccount>;

export const publicAccountResponse = z.strictObject({
  ...accountFields,
  avatarMediaId: z.string().min(1).nullable(),
}) satisfies z.ZodType<PublicAccount>;

export const sessionResponse = z.strictObject({
  account: publicAccountResponse,
}) satisfies z.ZodType<{ readonly account: PublicAccount }>;

export const loginTotpResponse = z.strictObject({
  // `/api/login/totp` returns only id/username/role, unlike `/api/session`,
  // which also includes avatarMediaId. Do not require the avatar here.
  account: setupAccountResponse,
}) satisfies z.ZodType<{ readonly account: PublicAccount }>;

export const loginPasswordResponse = z.strictObject({
  pendingToken: z.string().min(1),
  totpRequired: z.literal(true),
}) satisfies z.ZodType<{ readonly pendingToken: string; readonly totpRequired: true }>;

export const inviteValidateResponse = z.strictObject({
  valid: z.literal(true),
  expiresAt: z.string().min(1),
}) satisfies z.ZodType<{ readonly valid: true; readonly expiresAt: string }>;

export const createInviteResponse = z.strictObject({
  id: z.uuid(),
  code: z.string().min(1).max(256),
  expiresAt: z.string().min(1),
}) satisfies z.ZodType<CreateInviteResponse>;

export const inviteSummaryResponse = z.strictObject({
  id: z.uuid(),
  createdAt: z.string().min(1),
  expiresAt: z.string().min(1),
  usedBy: safePositive.nullable(),
  revokedAt: z.string().min(1).nullable(),
}) satisfies z.ZodType<InviteSummary>;

export const invitesResponse = z.strictObject({
  invites: z.array(inviteSummaryResponse),
}) satisfies z.ZodType<InvitesResponse>;

export const resetValidateResponse = z.strictObject({
  valid: z.literal(true),
  username: z.string().min(1),
  expiresAt: z.string().min(1),
}) satisfies z.ZodType<{
  readonly valid: true;
  readonly username: string;
  readonly expiresAt: string;
}>;

const memberSummaryResponse = z.strictObject({
  id: safePositive,
  username: z.string().min(1),
  role: accountRoleSchema,
  avatarMediaId: z.string().min(1).nullable(),
  status: memberStatusSchema,
});

export const membersResponse = z.strictObject({
  members: z.array(memberSummaryResponse),
}) satisfies z.ZodType<{ readonly members: readonly MemberSummary[] }>;

export const memberResetResponse = z.strictObject({
  url: z.string().min(1),
  expiresAt: z.string().min(1),
}) satisfies z.ZodType<MemberResetResponse>;

export const auditEntryResponse = z.strictObject({
  id: safePositive,
  actor: z.string(),
  action: z.string().min(1),
  target: z.string().nullable(),
  createdAt: z.string().min(1),
}) satisfies z.ZodType<AuditEntry>;

export const auditResponse = z.strictObject({
  entries: z.array(auditEntryResponse),
}) satisfies z.ZodType<AuditResponse>;

export const channelSummaryResponse = z.strictObject({
  id: safePositive,
  name: z.string().min(1).max(CHANNEL_NAME_MAX_LENGTH),
  topic: z.string().max(CHANNEL_TOPIC_MAX_LENGTH).nullable(),
  position: safeNonNegative,
  archivedAt: z.string().min(1).nullable(),
}) satisfies z.ZodType<ChannelSummary>;

export const channelsResponse = z.strictObject({
  channels: z.array(channelSummaryResponse),
}) satisfies z.ZodType<ChannelsResponse>;

export const createChannelResponse = z.strictObject({
  id: safePositive,
  name: z.string().min(1).max(CHANNEL_NAME_MAX_LENGTH),
}) satisfies z.ZodType<CreateChannelResponse>;

export const keysResponse = z.strictObject({
  keyVersion: safeNonNegative,
  rotationState: rotationStateSchema,
  keySuite: keySuiteSchema,
  encPrivateKey: z.string().min(1),
  seals: z.array(
    z.strictObject({
      keyVersion: safePositive,
      sealedKey: z.string().min(1),
    }),
  ),
}) satisfies z.ZodType<KeysResponse>;

export const keysPendingResponse = z.strictObject({
  keyVersion: safeNonNegative,
  members: z.array(
    z.strictObject({
      id: safePositive,
      publicKey: publicKeyInput,
      keySuite: keySuiteSchema,
      missingVersions: z.array(safePositive),
    }),
  ),
}) satisfies z.ZodType<KeysPendingResponse>;

export const grantSealsResponse = z.strictObject({
  written: safeNonNegative,
  skipped: safeNonNegative,
}) satisfies z.ZodType<GrantSealsResponse>;

export const rotateKeysResponse = z.strictObject({
  keyVersion: safePositive,
  rotationState: rotationStateSchema,
}) satisfies z.ZodType<RotateKeysResponse>;

export const syncMessageResponse = z.strictObject({
  seq: safePositive,
  id: z.string().min(1),
  channelId: safePositive,
  senderId: safePositive,
  keyVersion: safePositive,
  ciphertext: z.string().min(1),
  createdAt: z.string().min(1),
});

export const syncResponse = z.strictObject({
  messages: z.array(syncMessageResponse),
  hasMore: z.boolean(),
  configVersion: safeNonNegative,
  keyVersion: safeNonNegative,
  rotationState: rotationStateSchema,
  grantsPending: z.boolean(),
}) satisfies z.ZodType<SyncResponse>;

export const sendMessageResponse = z.strictObject({
  seq: safePositive,
  createdAt: z.string().min(1),
  keyVersion: safePositive,
}) satisfies z.ZodType<SendMessageResponse>;

export const mediaUploadResponse = z.strictObject({
  id: z.uuid(),
  bytes: safeNonNegative,
}) satisfies z.ZodType<MediaUploadResponse>;
