// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';
import { App } from './App';

// The guards are the subject here; the chat shell has its own tests.
vi.mock('./screens/ChatScreen', () => ({
  ChatScreen: () => <h1>Chat shell</h1>,
}));

vi.mock('./screens/SettingsScreen', () => ({
  SettingsScreen: () => <h1>Settings shell</h1>,
}));

vi.mock('./screens/AuditScreen', () => ({
  AuditScreen: () => <h1>Audit shell</h1>,
}));

function configFor(setupRequired: boolean): PublicConfig {
  return {
    serverName: 'Example Chat',
    setupRequired,
    joinEnabled: false,
    gifEnabled: false,
    pushEnabled: false,
    selfPasswordChangeEnabled: false,
    keySuite: KEY_SUITE,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

interface ServerOptions {
  readonly setupRequired: boolean;
  readonly signedIn?: boolean;
  readonly role?: 'admin' | 'member';
}

function mockServer(options: ServerOptions): void {
  fetchMock.mockImplementation((input) => {
    const url = requestUrl(input);

    if (url === '/api/config') {
      return Promise.resolve(jsonResponse(configFor(options.setupRequired)));
    }
    if (url === '/api/setup') {
      return Promise.resolve(jsonResponse({ required: options.setupRequired }));
    }
    if (url === '/api/session') {
      if (options.signedIn === true) {
        return Promise.resolve(
          jsonResponse({
            account: {
              id: 1,
              username: 'alex',
              role: options.role ?? 'admin',
              avatarMediaId: null,
            },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401),
      );
    }

    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  document.title = 'Chat';
});

describe('App routing guards', () => {
  it('shows a neutral loading card while booting', () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => undefined));

    render(<App />);

    expect(screen.getByRole('status')).toHaveTextContent(/^loading$/i);
  });

  it('sends a fresh instance to setup', async () => {
    mockServer({ setupRequired: true });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Create the first account' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/setup');
    expect(screen.getByText('Example Chat')).toBeInTheDocument();
  });

  it('uses the configured server name as the document title', async () => {
    mockServer({ setupRequired: false });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Example Chat');
  });

  it('sends an existing instance with no session to login', async () => {
    mockServer({ setupRequired: false });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Sign in' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });

  it('redirects a valid session away from /login to chat', async () => {
    window.history.replaceState(null, '', '/login');
    mockServer({ setupRequired: false, signedIn: true });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Chat shell' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/chat');
  });

  it('renders the chat shell for a channel route with a valid session', async () => {
    window.history.replaceState(null, '', '/channels/7');
    mockServer({ setupRequired: false, signedIn: true });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Chat shell' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/channels/7');
  });

  it('redirects a signed-out visitor away from /chat to login', async () => {
    window.history.replaceState(null, '', '/chat');
    mockServer({ setupRequired: false });

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });

  it('shows settings for a signed-in session', async () => {
    window.history.replaceState(null, '', '/settings');
    mockServer({ setupRequired: false, signedIn: true });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Settings shell' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings');
  });

  it('redirects a signed-out visitor away from /settings to login', async () => {
    window.history.replaceState(null, '', '/settings');
    mockServer({ setupRequired: false });

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });

  it('shows the audit page for an admin session', async () => {
    window.history.replaceState(null, '', '/audit');
    mockServer({ setupRequired: false, signedIn: true, role: 'admin' });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Audit shell' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/audit');
  });

  it('redirects a member away from /audit to chat', async () => {
    window.history.replaceState(null, '', '/audit');
    mockServer({ setupRequired: false, signedIn: true, role: 'member' });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Chat shell' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/chat');
  });

  it('redirects a signed-out visitor away from /audit to login', async () => {
    window.history.replaceState(null, '', '/audit');
    mockServer({ setupRequired: false });

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });

  it('redirects an unknown path to the root guard', async () => {
    window.history.replaceState(null, '', '/not-a-route');
    mockServer({ setupRequired: false });

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });

  it('shows a retry card when boot cannot reach the server', async () => {
    let configCalls = 0;
    fetchMock.mockImplementation((input) => {
      const url = requestUrl(input);

      if (url === '/api/config') {
        configCalls += 1;
        if (configCalls === 1) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return Promise.resolve(jsonResponse(configFor(true)));
      }
      if (url === '/api/setup') {
        return Promise.resolve(jsonResponse({ required: true }));
      }
      if (url === '/api/session') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'unauthorized', message: 'unauthorized' } },
            401,
          ),
        );
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    });

    render(<App />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/unable to load the server/i);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /try again/i }));

    expect(
      await screen.findByRole('heading', { name: 'Create the first account' }),
    ).toBeInTheDocument();
  });
});
