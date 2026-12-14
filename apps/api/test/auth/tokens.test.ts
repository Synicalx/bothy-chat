// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { TOKEN_BYTES } from '@bothy/shared/config';
import { describe, expect, it } from 'vitest';

import { hashToken, newToken } from '../../src/auth/tokens';
import {
  base64UrlToBytes,
  constantTimeEqualString,
} from '../../src/crypto';

describe('opaque tokens', () => {
  it('uses TOKEN_BYTES of randomness in base64url form', () => {
    const token = newToken();
    const other = newToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(base64UrlToBytes(token)?.length).toBe(TOKEN_BYTES);
    expect(other).not.toBe(token);
  });

  it('stores only a 64 character lowercase hex SHA-256 digest', async () => {
    const token = newToken();
    const hash = await hashToken(token);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(await hashToken(token)).toBe(hash);
  });

  it('compares secrets in constant time, including unequal lengths', () => {
    expect(constantTimeEqualString('same-secret', 'same-secret')).toBe(true);
    expect(constantTimeEqualString('same-secret', 'same-secreu')).toBe(false);
    expect(constantTimeEqualString('same-secret', 'same-secret-longer')).toBe(
      false,
    );
    expect(constantTimeEqualString('', '')).toBe(true);
  });
});
