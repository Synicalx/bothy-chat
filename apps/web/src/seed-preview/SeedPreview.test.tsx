import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SeedPreview } from './SeedPreview';

const validPreview = {
  generatedAt: '2026-12-11T00:00:00.000Z',
  channels: [
    { name: 'general', topic: 'General discussion', position: 1 },
    { name: 'random', topic: null, position: 2 },
  ],
  members: [
    { username: 'alex', role: 'admin' },
    { username: 'sam', role: 'member' },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushAsyncWork(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SeedPreview', () => {
  it('renders channels and members from a valid development preview', async () => {
    fetchMock.mockResolvedValue(jsonResponse(validPreview));

    render(<SeedPreview enabled />);

    expect(
      await screen.findByRole('heading', { name: 'Seeded preview' }),
    ).toBeInTheDocument();
    expect(screen.getByText('#general')).toBeInTheDocument();
    expect(screen.getByText('General discussion')).toBeInTheDocument();
    expect(screen.getByText('#random')).toBeInTheDocument();
    expect(screen.getByText('alex')).toBeInTheDocument();
    expect(screen.getByText('admin')).toBeInTheDocument();
    expect(screen.getByText('sam')).toBeInTheDocument();

    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe('/seed-preview.json');
    expect(call?.[1]?.method).toBe('GET');
    expect(call?.[1]?.credentials).toBe('same-origin');

    const headers = new Headers(call?.[1]?.headers);
    expect(headers.get('accept')).toBe('application/json');
  });

  it('renders nothing when the preview file is absent', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));

    render(<SeedPreview enabled />);
    await flushAsyncWork();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('heading', { name: 'Seeded preview' }),
    ).not.toBeInTheDocument();
  });

  it('renders nothing when the preview body is malformed JSON', async () => {
    fetchMock.mockResolvedValue(
      new Response('not json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(<SeedPreview enabled />);
    await flushAsyncWork();

    expect(
      screen.queryByRole('heading', { name: 'Seeded preview' }),
    ).not.toBeInTheDocument();
  });

  it('renders nothing when the preview does not match the schema', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        generatedAt: 'not-a-date',
        channels: [],
        members: [{ username: 'alex', role: 'owner' }],
      }),
    );

    render(<SeedPreview enabled />);
    await flushAsyncWork();

    expect(
      screen.queryByRole('heading', { name: 'Seeded preview' }),
    ).not.toBeInTheDocument();
  });

  it('renders nothing and stays silent on a network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SeedPreview enabled />);
    await flushAsyncWork();

    expect(
      screen.queryByRole('heading', { name: 'Seeded preview' }),
    ).not.toBeInTheDocument();
  });

  it('does not fetch or render when disabled', () => {
    render(<SeedPreview enabled={false} />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('heading', { name: 'Seeded preview' }),
    ).not.toBeInTheDocument();
  });
});
