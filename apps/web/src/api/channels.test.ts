// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EndpointValidationError,
  createChannel,
  getChannels,
  patchChannel,
} from './endpoints';
import { ApiClientError } from './transport';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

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

const general = {
  id: 1,
  name: 'general',
  topic: null,
  position: 0,
  archivedAt: null,
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('channel list', () => {
  it('reads every channel, archived included', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        channels: [
          general,
          {
            id: 2,
            name: 'old',
            topic: 'Retired',
            position: 3,
            archivedAt: '2026-12-11T09:00:00Z',
          },
        ],
      }),
    );

    await expect(getChannels()).resolves.toEqual({
      channels: [
        general,
        {
          id: 2,
          name: 'old',
          topic: 'Retired',
          position: 3,
          archivedAt: '2026-12-11T09:00:00Z',
        },
      ],
    });
    expect(lastCall().path).toBe('/api/channels');
  });

  it('rejects an unknown response field', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ channels: [{ ...general, extra: true }] }),
    );

    await expect(getChannels()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });

  it('rejects a missing topic field', async () => {
    const { topic: _unused, ...withoutTopic } = general;
    fetchMock.mockResolvedValue(jsonResponse({ channels: [withoutTopic] }));

    await expect(getChannels()).rejects.toMatchObject({
      kind: 'invalid_response',
    });
  });
});

describe('channel create', () => {
  it('trims and lowercases the name before fetching', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 4, name: 'random' }, 201));

    await expect(
      createChannel({ name: '  Random  ', topic: 'Anything goes' }),
    ).resolves.toEqual({ id: 4, name: 'random' });

    const { path, init } = lastCall();
    expect(path).toBe('/api/channels');
    expect(init.method).toBe('POST');
    expect(bodyOf(init)).toEqual({ name: 'random', topic: 'Anything goes' });
  });

  it('omits an absent topic', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 4, name: 'general' }, 201));

    await createChannel({ name: 'general' });

    expect(bodyOf(lastCall().init)).toEqual({ name: 'general' });
  });

  it('rejects a name with spaces before fetching', async () => {
    await expect(createChannel({ name: 'bad name' })).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an over-long name before fetching', async () => {
    await expect(
      createChannel({ name: 'a'.repeat(33) }),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an over-long topic before fetching', async () => {
    await expect(
      createChannel({ name: 'general', topic: 'x'.repeat(201) }),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a duplicate-name conflict as a generic API error', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'conflict', message: 'channel already exists' } },
        409,
      ),
    );

    const error = await createChannel({ name: 'general' }).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ApiClientError);
    if (!(error instanceof ApiClientError)) {
      throw new Error('Expected ApiClientError');
    }
    expect(error.code).toBe('conflict');
    expect(error.message).not.toContain('already exists');
  });
});

describe('channel patch', () => {
  it('sends a normalized patch and accepts 204', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      patchChannel(3, { name: '  General  ', topic: null, position: 2 }),
    ).resolves.toBeUndefined();

    const { path, init } = lastCall();
    expect(path).toBe('/api/channels/3');
    expect(init.method).toBe('PATCH');
    expect(bodyOf(init)).toEqual({
      name: 'general',
      topic: null,
      position: 2,
    });
  });

  it('accepts an archive-only patch', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await patchChannel(3, { archived: true });

    expect(bodyOf(lastCall().init)).toEqual({ archived: true });
  });

  it('rejects an empty patch before fetching', async () => {
    await expect(patchChannel(3, {})).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a negative position before fetching', async () => {
    await expect(patchChannel(3, { position: -1 })).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a non-integer channel id before fetching', async () => {
    await expect(patchChannel(1.5, { archived: true })).rejects.toBeInstanceOf(
      EndpointValidationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an over-long topic before fetching', async () => {
    await expect(
      patchChannel(3, { topic: 'x'.repeat(201) }),
    ).rejects.toBeInstanceOf(EndpointValidationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
