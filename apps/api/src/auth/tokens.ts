// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { TOKEN_BYTES } from '@bothy/shared/config';

import {
  base64ToBytes,
  bytesToBase64Url,
  randomBytes,
  sha256Hex,
} from '../crypto';

/**
 * Opaque tokens are 32 random bytes, base64url encoded, and only their
 * SHA-256 hex digest is stored. The digest is over the base64url text as the
 * client sends it. The plaintext form lives in the client cookie, pending login
 * body, or invite/reset link and is never written to D1.
 */

export function newToken(): string {
  return bytesToBase64Url(randomBytes(TOKEN_BYTES));
}

export async function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
}

/**
 * The server stores `hex SHA-256(authKey)` where `authKey` is the decoded 32
 * byte value, not its base64 text.
 */
export async function hashAuthKey(authKeyBase64: string): Promise<string> {
  const bytes = base64ToBytes(authKeyBase64);
  if (bytes === null || bytes.length !== 32) {
    throw new Error('Invalid auth key');
  }
  return sha256Hex(bytes);
}
