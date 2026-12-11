import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';
import { App } from './App';

const validConfig: PublicConfig = {
  serverName: 'Example Chat',
  setupRequired: true,
  gifEnabled: false,
  pushEnabled: false,
  selfPasswordChangeEnabled: false,
  keySuite: KEY_SUITE,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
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

describe('App', () => {
  it('shows a neutral loading state before configuration is available', () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));

    render(<App />);

    expect(screen.getByRole('status')).toHaveTextContent(/loading server configuration/i);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByText('Chat')).not.toBeInTheDocument();
  });

  it('renders the configured server name and the honest M0 status', async () => {
    fetchMock.mockResolvedValue(jsonResponse(validConfig));

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Example Chat' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Bothy')).toBeInTheDocument();
    expect(screen.getByText(/chat features are not implemented yet/i)).toBeInTheDocument();
  });

  it('makes a same-origin request without custom Origin or CORS headers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(validConfig));

    render(<App />);

    await screen.findByRole('heading', { name: 'Example Chat' });

    const call = fetchMock.mock.calls[0];
    expect(call?.[0]).toBe('/api/config');
    expect(call?.[1]?.method).toBe('GET');
    expect(call?.[1]?.credentials).toBe('same-origin');
    expect(call?.[1]?.mode).toBeUndefined();

    const headers = new Headers(call?.[1]?.headers);
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.has('origin')).toBe(false);
    expect(
      [...headers.keys()].some((name) => name.startsWith('access-control-')),
    ).toBe(false);
  });

  it('rejects a malformed configuration and shows the generic error state', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ serverName: 'Example Chat' }));

    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /unable to load configuration/i,
    );
    expect(screen.queryByText('Example Chat')).not.toBeInTheDocument();
  });

  it('shows a generic API error without leaking the API message, then retries', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'internal', message: 'database secret detail' } },
          500,
        ),
      )
      .mockResolvedValueOnce(jsonResponse(validConfig));

    render(<App />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/unable to load configuration/i);
    expect(alert).not.toHaveTextContent(/database secret detail/i);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(
      await screen.findByRole('heading', { name: 'Example Chat' }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the generic error state on a network failure, then retries', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(validConfig));

    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /unable to load configuration/i,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(
      await screen.findByRole('heading', { name: 'Example Chat' }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
