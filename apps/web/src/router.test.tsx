// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { matchRoute, navigate, useRoute } from './router';

function RouteProbe() {
  const route = useRoute();
  const params = Object.entries(route.params)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
  return <p>{`${route.path}|${params}`}</p>;
}

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('matchRoute', () => {
  it('matches exact paths and ignores query strings', () => {
    expect(matchRoute('/login')).toEqual({ path: '/login', params: {} });
    expect(matchRoute('/login?next=%2Fchat')).toEqual({
      path: '/login',
      params: {},
    });
    expect(matchRoute('/chat#fragment')).toEqual({ path: '/chat', params: {} });
    expect(matchRoute('/settings')).toEqual({ path: '/settings', params: {} });
    expect(matchRoute('/audit')).toEqual({ path: '/audit', params: {} });
  });

  it('extracts and decodes the channel id', () => {
    expect(matchRoute('/channels/42')).toEqual({
      path: '/channels/:id',
      params: { id: '42' },
    });
    expect(matchRoute('/channels/hello%20world')).toEqual({
      path: '/channels/:id',
      params: { id: 'hello world' },
    });
  });

  it('leaves an unknown path unchanged', () => {
    expect(matchRoute('/not-a-route')).toEqual({
      path: '/not-a-route',
      params: {},
    });
  });
});

describe('useRoute and navigate', () => {
  it('re-renders after navigate', () => {
    window.history.replaceState(null, '', '/');
    render(<RouteProbe />);
    expect(screen.getByText('/|')).toBeInTheDocument();

    act(() => {
      navigate('/setup');
    });

    expect(screen.getByText('/setup|')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/setup');
  });

  it('supports replace navigation', () => {
    window.history.replaceState(null, '', '/join#code');
    const historyLength = window.history.length;
    render(<RouteProbe />);

    act(() => {
      navigate('/login', { replace: true });
    });

    expect(screen.getByText('/login|')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    expect(window.history.length).toBe(historyLength);
  });

  it('updates on popstate', () => {
    window.history.replaceState(null, '', '/login');
    render(<RouteProbe />);

    act(() => {
      window.history.pushState(null, '', '/channels/7');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(screen.getByText('/channels/:id|id=7')).toBeInTheDocument();
  });

  it('renders channel params from the initial location with a query', () => {
    window.history.replaceState(null, '', '/channels/9?before=2');
    render(<RouteProbe />);
    expect(screen.getByText('/channels/:id|id=9')).toBeInTheDocument();
  });
});
