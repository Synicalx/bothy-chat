import type { KeySuite } from './config';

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
  readonly pushEnabled: boolean;
  /** Present only when pushEnabled is true. */
  readonly vapidPublicKey?: string;
  readonly selfPasswordChangeEnabled: boolean;
  readonly keySuite: KeySuite;
}
