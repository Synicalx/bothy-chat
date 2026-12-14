// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLOB_VERSION,
  NONCE_BYTES,
  TAG_BYTES,
  bytesToBase64,
} from '@bothy/shared/crypto';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

import { EndpointValidationError, sendMessage } from './endpoints';
import { ApiClientError } from './transport';

const ID = 'b3f1c0de-0000-4000-8000-000000000000';
const CREATED_AT = '2026-12-11T09:00:00.000Z';
const MIN_CIPHERTEXT_BYTES = 1 + NONCE_BYTES + TAG_BYTES;

function blob(length: number, version = BLOB_VERSION): string {
  const bytes = new Uint8Array(length);
  bytes[0] = version;
  return bytesToBase64(bytes);
}

const CIPHERTEXT = blob(MIN_CIPHERTEXT_BYTES);

function request(overrides: Record<string, unknown> = {}): {
  id: string;
  channelId: number;
  keyVersion: number;
  ciphertext: string;
} {
  return {
    id: ID,
    channelId: 3,
    keyVersion: 1,
    ciphertext: CIPHERTEXT,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn<typeof fetch>();

function lastCall(): { path: string; init: RequestInit } {
  const call = fetchMock.mock.calls[0];
  if (call === undefined || call[1] === undefined) {
    throw new Error('fetch was not called with init');
  }
  return { path: String(call[0]), init: call[1] };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('send message endpoint', () => {
  it('posts a valid ciphertext and returns the acknowledged row', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ seq: 12, createdAt: CREATED_AT, keyVersion: 1 }, 201),
    );

    await expect(sendMessage(request())).resolves.toEqual({
      seq: 12,
      createdAt: CREATED_AT,
      keyVersion: 1,
    });

    const { path, init } = lastCall();
    expect(path).toBe('/api/messages');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(request());
    expect((init.headers as Record<string, string>)['X-Bothy']).toBe('1');
  });

  it('rejects an unknown response field', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        seq: 12,
        createdAt: CREATED_AT,
        keyVersion: 1,
        extra: true,
      }),
    );

    await expect(sendMessage(request())).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects a response that is not shaped like a send acknowledgement', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ seq: 0, keyVersion: 1 }));

    await expect(sendMessage(request())).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('treats a 204 as an invalid response, because send always returns a body', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(sendMessage(request())).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects a ciphertext without a 0x01 version byte before fetching', async () => {
    await expect(
      sendMessage(request({ ciphertext: blob(MIN_CIPHERTEXT_BYTES, 0x02) })),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an empty ciphertext payload before fetching', async () => {
    await expect(
      sendMessage(request({ ciphertext: blob(MIN_CIPHERTEXT_BYTES - 1) })),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an over-sized ciphertext before fetching', async () => {
    await expect(
      sendMessage(
        request({ ciphertext: blob(MAX_MESSAGE_CIPHERTEXT_BYTES + 1) }),
      ),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid id, channel, or version before fetching', async () => {
    for (const overrides of [
      { id: 'not-a-uuid' },
      { channelId: 0 },
      { keyVersion: 0 },
      { keyVersion: 1.5 },
    ]) {
      await expect(sendMessage(request(overrides))).rejects.toBeInstanceOf(
        EndpointValidationError,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown request field before fetching', async () => {
    await expect(
      sendMessage({ ...request(), extra: true } as never),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a key rotation rejection as a generic API code', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'key_rotation_required',
            message: 'The key version is not current',
          },
        },
        409,
      ),
    );

    const error = await sendMessage(request()).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiClientError);
    if (!(error instanceof ApiClientError)) {
      throw new Error('Expected ApiClientError');
    }
    expect(error.code).toBe('key_rotation_required');
    expect(error.message).not.toContain('not current');
  });
});
