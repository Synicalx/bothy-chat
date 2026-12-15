// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64, encodeBase32 } from '@bothy/shared/crypto';

import {
  EndpointValidationError,
  createInvite,
  createMemberReset,
  deleteInvite,
  deleteMember,
  deletePushSubscribe,
  getAudit,
  getInvites,
  getKeys,
  getKeysPending,
  getMembers,
  getSalt,
  getSession,
  getSetupStatus,
  getSync,
  grantKeys,
  patchMemberRole,
  postInviteValidate,
  postLoginPassword,
  postLoginTotp,
  postLogout,
  postPushSubscribe,
  postRegister,
  postReset,
  postResetValidate,
  postSetupAccount,
  rotateKeys,
} from './endpoints';

function filled(length: number, value: number): Uint8Array {
  return new Uint8Array(length).fill(value);
}

function versioned(length: number, version: number): Uint8Array {
  const bytes = filled(length, 0);
  bytes[0] = version;
  return bytes;
}

function sealFixture(length = 1194): Uint8Array {
  const bytes = filled(length, 0);
  bytes[0] = 0x02;
  if (length > 1) {
    bytes[1] = 0x01;
  }
  return bytes;
}

const SALT = bytesToBase64(filled(16, 1));
const AUTH_KEY = bytesToBase64(filled(32, 2));
const PUBLIC_KEY = bytesToBase64(filled(1216, 3));
const ENC_PRIVATE_KEY = bytesToBase64(versioned(2473, 0x01));
const TOTP_SECRET = encodeBase32(filled(20, 4));
const SEALED_KEY = bytesToBase64(sealFixture());

const material = {
  salt: SALT,
  authKey: AUTH_KEY,
  publicKey: PUBLIC_KEY,
  encPrivateKey: ENC_PRIVATE_KEY,
  totpSecret: TOTP_SECRET,
  totpCode: '123456',
};

const account = { id: 1, username: 'alex', role: 'admin' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

const fetchMock = vi.fn<typeof fetch>();

function lastCall(): { path: string; init: RequestInit } {
  const call = fetchMock.mock.calls[0];
  if (call === undefined || call[1] === undefined) {
    throw new Error('fetch was not called with init');
  }
  return { path: String(call[0]), init: call[1] };
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('setup and auth endpoints', () => {
  it('reads setup status', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ required: false }));
    await expect(getSetupStatus()).resolves.toEqual({ required: false });
  });

  it('rejects unknown response fields', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ required: false, extra: true }));
    await expect(getSetupStatus()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('gets a salt for a lowercase username', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ salt: SALT }));

    await expect(getSalt('alex')).resolves.toEqual({ salt: SALT });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/accounts/salt?username=alex');
  });

  it('rejects an uppercase username before fetching', async () => {
    await expect(getSalt('Alex')).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates the bootstrap account with the setup token header', async () => {
    fetchMock.mockResolvedValue(jsonResponse(account, 201));

    await expect(
      postSetupAccount({ ...material, username: 'alex' }, 'setup-token'),
    ).resolves.toEqual(account);

    const { path, init } = lastCall();
    const headers = init.headers as Record<string, string>;
    expect(path).toBe('/api/setup/account');
    expect(headers['X-Setup-Token']).toBe('setup-token');
    expect(bodyOf(init)).toMatchObject({ username: 'alex', salt: SALT });
  });

  it('registers from an invite', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 2, username: 'sam', role: 'member' }, 201));

    await expect(
      postRegister({ ...material, username: 'sam', inviteCode: 'invite-code' }),
    ).resolves.toEqual({ id: 2, username: 'sam', role: 'member' });

    const { path, init } = lastCall();
    expect(path).toBe('/api/register');
    expect(bodyOf(init)).toMatchObject({ inviteCode: 'invite-code', username: 'sam' });
  });

  it('validates an invite code in the body', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ valid: true, expiresAt: '2026-12-18T09:00:00Z' }),
    );

    await expect(postInviteValidate('code')).resolves.toEqual({
      valid: true,
      expiresAt: '2026-12-18T09:00:00Z',
    });

    const { path, init } = lastCall();
    expect(path).toBe('/api/invites/validate');
    expect(bodyOf(init)).toEqual({ code: 'code' });
  });

  it('returns the pending password token', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ pendingToken: 'pending', totpRequired: true }),
    );

    await expect(postLoginPassword('alex', AUTH_KEY)).resolves.toEqual({
      pendingToken: 'pending',
      totpRequired: true,
    });

    const { path, init } = lastCall();
    expect(path).toBe('/api/login/password');
    expect(bodyOf(init)).toEqual({ username: 'alex', authKey: AUTH_KEY });
  });

  it('rejects a bad auth key before fetching', async () => {
    await expect(
      postLoginPassword('alex', bytesToBase64(filled(31, 2))),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('completes TOTP login without requiring an avatar field', async () => {
    // `/api/login/totp` returns only id, username, and role. `/api/session`
    // is the route that also includes avatarMediaId.
    fetchMock.mockResolvedValue(jsonResponse({ account }));

    await expect(postLoginTotp('pending', '123456')).resolves.toEqual({ account });

    expect(lastCall().path).toBe('/api/login/totp');
  });

  it('logs out with a 204', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(postLogout()).resolves.toBeUndefined();
    expect(lastCall().path).toBe('/api/logout');
  });

  it('reads the session account', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ account: { ...account, avatarMediaId: 'avatar-id' } }),
    );

    await expect(getSession()).resolves.toEqual({
      account: { ...account, avatarMediaId: 'avatar-id' },
    });
  });

  it('rejects a session response without avatarMediaId', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ account }));

    await expect(getSession()).rejects.toMatchObject({ kind: 'invalid_response' });
  });
});

describe('member and key endpoints', () => {
  it('lists members', async () => {
    const members = [
      {
        id: 1,
        username: 'alex',
        role: 'admin',
        avatarMediaId: null,
        status: 'active',
      },
    ];
    fetchMock.mockResolvedValue(jsonResponse({ members }));

    await expect(getMembers()).resolves.toEqual({ members });
  });

  it('reads keys', async () => {
    const keys = {
      keyVersion: 2,
      rotationState: 'idle',
      keySuite: 'xwing-v1',
      encPrivateKey: ENC_PRIVATE_KEY,
      seals: [{ keyVersion: 1, sealedKey: SEALED_KEY }],
    };
    fetchMock.mockResolvedValue(jsonResponse(keys));

    await expect(getKeys()).resolves.toEqual(keys);
    expect(lastCall().path).toBe('/api/keys');
  });

  it('rejects a key response with an unknown seal field', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        keyVersion: 1,
        rotationState: 'idle',
        keySuite: 'xwing-v1',
        encPrivateKey: ENC_PRIVATE_KEY,
        seals: [{ keyVersion: 1, sealedKey: SEALED_KEY, extra: true }],
      }),
    );

    await expect(getKeys()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('reads pending grants', async () => {
    const pending = {
      keyVersion: 2,
      members: [
        {
          id: 2,
          publicKey: PUBLIC_KEY,
          keySuite: 'xwing-v1',
          missingVersions: [1, 2],
        },
      ],
    };
    fetchMock.mockResolvedValue(jsonResponse(pending));

    await expect(getKeysPending()).resolves.toEqual(pending);
    expect(lastCall().path).toBe('/api/keys/pending');
  });

  it('grants key seals', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ written: 1, skipped: 0 }, 201));

    await expect(
      grantKeys([{ accountId: 2, keyVersion: 1, sealedKey: SEALED_KEY }]),
    ).resolves.toEqual({ written: 1, skipped: 0 });

    const { path, init } = lastCall();
    expect(path).toBe('/api/keys');
    expect(bodyOf(init)).toEqual({
      seals: [{ accountId: 2, keyVersion: 1, sealedKey: SEALED_KEY }],
    });
  });

  it('rejects a malformed seal before fetching', async () => {
    await expect(
      grantKeys([
        { accountId: 2, keyVersion: 1, sealedKey: bytesToBase64(versioned(1193, 0x02)) },
      ]),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rotates the key version', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ keyVersion: 2, rotationState: 'granting' }),
    );

    await expect(
      rotateKeys(1, 2, [{ accountId: 1, sealedKey: SEALED_KEY }]),
    ).resolves.toEqual({ keyVersion: 2, rotationState: 'granting' });

    const { path, init } = lastCall();
    expect(path).toBe('/api/keys/rotate');
    expect(bodyOf(init)).toEqual({
      fromVersion: 1,
      toVersion: 2,
      seals: [{ accountId: 1, sealedKey: SEALED_KEY }],
    });
  });

  it('rejects a non-consecutive rotation before fetching', async () => {
    await expect(
      rotateKeys(1, 3, [{ accountId: 1, sealedKey: SEALED_KEY }]),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('admin member and audit endpoints', () => {
  it('changes a role with a PATCH and a TOTP header', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(patchMemberRole(2, 'admin', '123456')).resolves.toBeUndefined();

    const { path, init } = lastCall();
    const headers = init.headers as Record<string, string>;
    expect(path).toBe('/api/members/2');
    expect(init.method).toBe('PATCH');
    expect(headers['X-TOTP-Code']).toBe('123456');
    expect(headers['X-Bothy']).toBe('1');
    expect(bodyOf(init)).toEqual({ role: 'admin' });
  });

  it('rejects an unknown role before fetching', async () => {
    await expect(
      patchMemberRole(
        2,
        'owner' as unknown as Parameters<typeof patchMemberRole>[1],
        '123456',
      ),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('disables a member with a bodyless DELETE and a TOTP header', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(deleteMember(3, '654321')).resolves.toBeUndefined();

    const { path, init } = lastCall();
    const headers = init.headers as Record<string, string>;
    expect(path).toBe('/api/members/3');
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect(headers['X-TOTP-Code']).toBe('654321');
    expect(headers['X-Bothy']).toBe('1');
  });

  it('creates a reset link with an empty body', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          url: 'https://chat.example.test/reset#reset-token-once',
          expiresAt: '2026-12-16T09:00:00Z',
        },
        201,
      ),
    );

    await expect(createMemberReset(2, '123456')).resolves.toEqual({
      url: 'https://chat.example.test/reset#reset-token-once',
      expiresAt: '2026-12-16T09:00:00Z',
    });

    const { path, init } = lastCall();
    const headers = init.headers as Record<string, string>;
    expect(path).toBe('/api/members/2/reset');
    expect(init.method).toBe('POST');
    expect(headers['X-TOTP-Code']).toBe('123456');
    expect(bodyOf(init)).toEqual({});
  });

  it('rejects a malformed reset response', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { url: 'https://chat.example.test/reset#token', expiresAt: '2026-12-16T09:00:00Z', token: 'x' },
        201,
      ),
    );

    await expect(createMemberReset(2, '123456')).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('parses the audit trail newest first without extra fields', async () => {
    const entries = [
      {
        id: 9,
        actor: 'alex',
        action: 'member.role',
        target: 'sam',
        createdAt: '2026-12-15T09:00:00Z',
      },
      {
        id: 8,
        actor: 'alex',
        action: 'channel.create',
        target: null,
        createdAt: '2026-12-15T08:00:00Z',
      },
    ];
    fetchMock.mockResolvedValue(jsonResponse({ entries }));

    await expect(getAudit()).resolves.toEqual({ entries });
    expect(lastCall().path).toBe('/api/audit?limit=100');
  });

  it('rejects an audit entry with an unexpected field', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        entries: [
          {
            id: 9,
            actor: 'alex',
            action: 'member.role',
            target: 'sam',
            createdAt: '2026-12-15T09:00:00Z',
            totpCode: '123456',
          },
        ],
      }),
    );

    await expect(getAudit()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('adds a trimmed, encoded search query only when non-empty', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ entries: [] }));

    await getAudit(200, '  Alice & bob/../?  ');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/audit?limit=200&q=Alice%20%26%20bob%2F..%2F%3F',
    );
  });

  it('omits an empty or whitespace-only search', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ entries: [] })));

    await getAudit(100, '');
    await getAudit(100, '   ');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/audit?limit=100');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/audit?limit=100');
  });

  it('rejects an oversized search query before fetching', async () => {
    await expect(getAudit(100, 'a'.repeat(101))).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(
      getAudit(100, 42 as unknown as string),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects malformed member ids, codes, and audit limits before fetching', async () => {
    await expect(patchMemberRole(0, 'admin', '123456')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(deleteMember(1.5, '123456')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(createMemberReset(-1, '123456')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(patchMemberRole(2, 'admin', '12345')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(deleteMember(2, 'abcdef')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(getAudit(0)).rejects.toBeInstanceOf(EndpointValidationError);
    await expect(getAudit(201)).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sync endpoint', () => {
  const sync = {
    messages: [],
    hasMore: false,
    configVersion: 4,
    keyVersion: 2,
    rotationState: 'idle',
    grantsPending: false,
  };

  it('builds a query only from supplied values', async () => {
    fetchMock.mockResolvedValue(jsonResponse(sync));

    await expect(getSync()).resolves.toEqual(sync);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sync');
  });

  it('includes since and limit when supplied', async () => {
    fetchMock.mockResolvedValue(jsonResponse(sync));

    await getSync(12, 50);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sync?since=12&limit=50');
  });

  it('rejects a negative cursor before fetching', async () => {
    await expect(getSync(-1)).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a zero limit before fetching', async () => {
    await expect(getSync(0, 0)).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('invite endpoints', () => {
  const inviteId = '00000000-0000-4000-8000-000000000000';

  it('creates an invite with the expiry in the body and TOTP in a header', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          id: inviteId,
          code: 'invite-code-once',
          expiresAt: '2026-12-13T09:00:00Z',
        },
        201,
      ),
    );

    await expect(
      createInvite({ expiresInHours: 12 }, '123456'),
    ).resolves.toEqual({
      id: inviteId,
      code: 'invite-code-once',
      expiresAt: '2026-12-13T09:00:00Z',
    });

    const { path, init } = lastCall();
    const headers = init.headers as Record<string, string>;
    expect(path).toBe('/api/invites');
    expect(init.method).toBe('POST');
    expect(headers['X-TOTP-Code']).toBe('123456');
    expect(bodyOf(init)).toEqual({ expiresInHours: 12 });
  });

  it('rejects an expiry outside 1 to 24 hours before fetching', async () => {
    await expect(createInvite({ expiresInHours: 25 }, '123456')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    await expect(createInvite({ expiresInHours: 0 }, '123456')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed authenticator code before fetching', async () => {
    await expect(createInvite({ expiresInHours: 12 }, '12345')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists invites without codes', async () => {
    const invite = {
      id: inviteId,
      createdAt: '2026-12-12T09:00:00Z',
      expiresAt: '2026-12-13T09:00:00Z',
      usedBy: null,
      revokedAt: null,
    };
    fetchMock.mockResolvedValue(jsonResponse({ invites: [invite] }));

    await expect(getInvites()).resolves.toEqual({ invites: [invite] });
    expect(lastCall().path).toBe('/api/invites');
  });

  it('rejects an invite list that includes a code', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        invites: [
          {
            id: inviteId,
            createdAt: '2026-12-12T09:00:00Z',
            expiresAt: '2026-12-13T09:00:00Z',
            usedBy: null,
            revokedAt: null,
            code: 'must-not-be-here',
          },
        ],
      }),
    );

    await expect(getInvites()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('revokes an invite with a bodyless DELETE', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(deleteInvite(inviteId)).resolves.toBeUndefined();

    const { path, init } = lastCall();
    expect(path).toBe(`/api/invites/${inviteId}`);
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['X-Bothy']).toBe('1');
  });

  it('rejects a malformed invite id before fetching', async () => {
    await expect(deleteInvite('not-a-uuid')).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('push endpoints', () => {
  const endpoint = 'https://push.example.test/subscription/abc';
  const keys = { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) };

  it('registers a browser subscription', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 201 }));

    await expect(postPushSubscribe({ endpoint, keys })).resolves.toBeUndefined();

    const { path, init } = lastCall();
    expect(path).toBe('/api/push/subscribe');
    expect(init.method).toBe('POST');
    expect(bodyOf(init)).toEqual({ endpoint, keys });
  });

  it('removes a browser subscription with a DELETE body', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(deletePushSubscribe({ endpoint })).resolves.toBeUndefined();

    const { path, init } = lastCall();
    expect(path).toBe('/api/push/subscribe');
    expect(init.method).toBe('DELETE');
    expect(bodyOf(init)).toEqual({ endpoint });
  });

  it('rejects a non-HTTPS endpoint before fetching', async () => {
    await expect(
      postPushSubscribe({
        endpoint: 'http://push.example.test/subscription/abc',
        keys,
      }),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects unknown subscription fields before fetching', async () => {
    await expect(
      postPushSubscribe({
        endpoint,
        keys: { ...keys, extra: 'no' },
      } as unknown as Parameters<typeof postPushSubscribe>[0]),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('reset endpoints', () => {
  it('validates a reset token', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        valid: true,
        username: 'sam',
        expiresAt: '2026-12-12T09:00:00Z',
      }),
    );

    await expect(postResetValidate('token')).resolves.toEqual({
      valid: true,
      username: 'sam',
      expiresAt: '2026-12-12T09:00:00Z',
    });

    const { path, init } = lastCall();
    expect(path).toBe('/api/reset/validate');
    expect(bodyOf(init)).toEqual({ token: 'token' });
  });

  it('submits a reset with a 204', async () => {
    fetchMock.mockResolvedValue(noContent());

    await expect(postReset({ ...material, token: 'token' })).resolves.toBeUndefined();

    const { path, init } = lastCall();
    expect(path).toBe('/api/reset');
    expect(bodyOf(init)).toMatchObject({ token: 'token', publicKey: PUBLIC_KEY });
  });

  it('rejects an encPrivateKey without the 0x01 version byte', async () => {
    await expect(
      postReset({
        ...material,
        encPrivateKey: bytesToBase64(versioned(2473, 0x02)),
        token: 'token',
      }),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a salt of the wrong length', async () => {
    await expect(
      postSetupAccount(
        { ...material, salt: bytesToBase64(filled(15, 1)), username: 'alex' },
        'setup-token',
      ),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
