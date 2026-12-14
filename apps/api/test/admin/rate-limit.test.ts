// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { beforeEach, describe, expect, it } from 'vitest';

import { resetDatabase } from '../db/helpers';
import {
  currentCode,
  makeAuthKey,
  makeEncPrivateKey,
  makeSalt,
  seedAccount,
  TEST_DB,
} from '../auth/helpers';
import {
  makeEnv,
  readJson,
  requestApi,
} from '../helpers';
import { createSessionFor, jsonMutation } from './helpers';

function expectRateLimited(response: Response): void {
  expect(response.status).toBe(429);
  expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
}

beforeEach(async () => {
  await resetDatabase(TEST_DB);
});

describe('D1 rate limits on the M2 surface', () => {
  it('limits invite validation to 20 per hour per IP', async () => {
    for (let index = 0; index < 20; index += 1) {
      const response = await jsonMutation('/api/invites/validate', {
        code: `unknown-${index}`,
      });
      expect(response.status, String(index)).toBe(403);
    }
    expectRateLimited(
      await jsonMutation('/api/invites/validate', { code: 'unknown-final' }),
    );
  });

  it('limits reset validation and submission to 10 per hour per IP', async () => {
    for (let index = 0; index < 10; index += 1) {
      const response = await jsonMutation('/api/reset/validate', {
        token: `unknown-${index}`,
      });
      expect(response.status, String(index)).toBe(403);
    }
    expectRateLimited(
      await jsonMutation('/api/reset/validate', { token: 'unknown-final' }),
    );
  });

  it('limits self password changes to 5 per hour per account', async () => {
    const seeded = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(seeded.account);
    const env = makeEnv({ ALLOW_SELF_PASSWORD_CHANGE: 'true' });
    const body = {
      currentAuthKey: makeAuthKey(),
      salt: makeSalt(),
      authKey: makeAuthKey(),
      encPrivateKey: makeEncPrivateKey(),
    };

    for (let index = 0; index < 5; index += 1) {
      const response = await jsonMutation('/api/account/password', body, {
        cookie: session.cookie,
        env,
      });
      expect(response.status, String(index)).toBe(401);
    }
    expectRateLimited(
      await jsonMutation('/api/account/password', body, {
        cookie: session.cookie,
        env,
      }),
    );
  });

  it('limits step-up TOTP attempts to 5 per 15 minutes per admin', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const target = await seedAccount({ username: 'bob' });
    const session = await createSessionFor(admin.account);
    const current = await currentCode(admin.secret);
    const wrong = current === '000000' ? '000001' : '000000';

    for (let index = 0; index < 5; index += 1) {
      const response = await jsonMutation(
        `/api/members/${target.account.id}`,
        { role: 'admin' },
        { cookie: session.cookie, code: wrong },
      );
      expect(response.status, String(index)).toBe(401);
    }

    expectRateLimited(
      await jsonMutation(
        `/api/members/${target.account.id}`,
        { role: 'admin' },
        { cookie: session.cookie, code: wrong },
      ),
    );
  });

  it('limits invite list, create, and revoke to 60 per hour per admin', async () => {
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);

    for (let index = 0; index < 60; index += 1) {
      const response = await requestApi('/api/invites', { cookie: session.cookie });
      expect(response.status, String(index)).toBe(200);
    }

    expectRateLimited(await requestApi('/api/invites', { cookie: session.cookie }));
  });
});

describe('local rate limits on the M2 surface', () => {
  it('limits the member list to 60 per minute per account', async () => {
    const member = await seedAccount({ username: 'alice' });
    const session = await createSessionFor(member.account);

    for (let index = 0; index < 60; index += 1) {
      const response = await requestApi('/api/members', { cookie: session.cookie });
      expect(response.status, String(index)).toBe(200);
    }

    expectRateLimited(await requestApi('/api/members', { cookie: session.cookie }));
  });

  it('limits audit reads to 60 per minute per admin', async () => {
    // Account 1 is the filler so the local bucket for this test uses account 2,
    // avoiding any bucket left behind by the member-list test above.
    await seedAccount({ username: 'filler' });
    const admin = await seedAccount({ username: 'admin', role: 'admin' });
    const session = await createSessionFor(admin.account);

    for (let index = 0; index < 60; index += 1) {
      const response = await requestApi('/api/audit', { cookie: session.cookie });
      expect(response.status, String(index)).toBe(200);
    }

    expectRateLimited(await requestApi('/api/audit', { cookie: session.cookie }));
    expect(await readJson(await requestApi('/api/audit', { cookie: session.cookie }))).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests' },
    });
  });
});
