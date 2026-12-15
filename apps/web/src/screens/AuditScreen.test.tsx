// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuditEntry } from '../api/schemas';
import { ApiClientError } from '../api/transport';
import { renderWithApp, testConfig } from '../test/app-context';
import { AuditScreen } from './AuditScreen';

const mocks = vi.hoisted(() => ({
  getAudit: vi.fn(),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getAudit: mocks.getAudit,
  };
});

const ADMIN_SESSION = {
  account: { id: 7, username: 'alex', role: 'admin' as const },
};

const MEMBER_SESSION = {
  account: { id: 8, username: 'sam', role: 'member' as const },
};

function renderAudit(
  overrides: Parameters<typeof renderWithApp>[1] = {},
) {
  return renderWithApp(<AuditScreen />, {
    config: testConfig,
    session: ADMIN_SESSION,
    ...overrides,
  });
}

function auditFixture(
  overrides: Partial<AuditEntry> & { readonly id: number },
): AuditEntry {
  return {
    actor: 'alex',
    action: 'member.role',
    target: 'sam',
    createdAt: '2026-12-15T09:00:00Z',
    ...overrides,
  };
}

function itemAt(items: readonly HTMLElement[], index: number): HTMLElement {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Missing list item at index ${index}`);
  }
  return item;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.getAudit.mockReset();
  mocks.getAudit.mockResolvedValue({ entries: [] });
});

describe('AuditScreen access and layout', () => {
  it('shows the admin page, back link, server name, and search controls', async () => {
    renderAudit();

    expect(
      await screen.findByRole('heading', { name: 'Audit log' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Example Chat').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /back to settings/i })).toHaveAttribute(
      'href',
      '/settings',
    );

    const search = screen.getByLabelText('Search audit log');
    expect(search).toHaveAttribute('placeholder', 'Admin, action, or target');
    expect(search).toHaveAttribute('maxlength', '100');
    expect(screen.getByText(/up to 200 newest matching entries/i)).toBeInTheDocument();
  });

  it('renders nothing for a non-admin session', () => {
    renderAudit({ session: MEMBER_SESSION });

    expect(screen.queryByRole('heading', { name: 'Audit log' })).not.toBeInTheDocument();
    expect(mocks.getAudit).not.toHaveBeenCalled();
  });

  it('shows the initial loading state', () => {
    mocks.getAudit.mockReturnValue(new Promise<never>(() => undefined));
    renderAudit();

    expect(screen.getByText('Loading audit log…')).toBeInTheDocument();
  });
});

describe('AuditScreen results', () => {
  it('requests up to 200 rows and renders newest first with human labels', async () => {
    mocks.getAudit.mockResolvedValue({
      entries: [
        auditFixture({ id: 9, action: 'member.role', target: 'sam' }),
        auditFixture({
          id: 8,
          action: 'channel.create',
          target: null,
          actor: 'ada',
        }),
        auditFixture({ id: 7, action: 'custom.action', target: 'invite' }),
        auditFixture({ id: 6, action: 'member.reset', target: 'sam', actor: '' }),
      ],
    });
    renderAudit();

    expect(mocks.getAudit).toHaveBeenCalledWith(200, '');

    const list = await screen.findByRole('list', { name: 'Audit log' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(within(itemAt(rows, 0)).getByText('Changed role')).toBeInTheDocument();
    expect(within(itemAt(rows, 0)).getByText('alex')).toBeInTheDocument();
    expect(within(itemAt(rows, 0)).getByText('sam')).toBeInTheDocument();
    expect(within(itemAt(rows, 1)).getByText('Created channel')).toBeInTheDocument();
    expect(within(itemAt(rows, 2)).getByText('custom.action')).toBeInTheDocument();
    expect(within(itemAt(rows, 3)).getByText('Created reset link')).toBeInTheDocument();
    expect(within(itemAt(rows, 3)).getByText('Unknown admin')).toBeInTheDocument();
    expect(list.querySelectorAll('time')).toHaveLength(4);
  });

  it('does not render codes, reset URLs, tokens, or keys', async () => {
    mocks.getAudit.mockResolvedValue({
      entries: [auditFixture({ id: 1, action: 'invite.create', target: 'invite-1' })],
    });
    renderAudit();

    await screen.findByRole('list', { name: 'Audit log' });
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('/reset#');
    expect(text).not.toContain('/join#');
    expect(text).not.toContain('invite-code');
    expect(text).not.toContain('123456');
  });

  it('shows the empty state when no admin actions exist', async () => {
    renderAudit();

    expect(await screen.findByText('No admin actions yet.')).toBeInTheDocument();
  });

  it('shows the no-match state after a search', async () => {
    renderAudit();
    await screen.findByText('No admin actions yet.');

    fireEvent.change(screen.getByLabelText('Search audit log'), {
      target: { value: 'nobody' },
    });

    expect(
      await screen.findByText('No audit entries match that search.', undefined, {
        timeout: 3_000,
      }),
    ).toBeInTheDocument();
    expect(mocks.getAudit).toHaveBeenLastCalledWith(200, 'nobody');
  });

  it('shows a safe error and retries', async () => {
    mocks.getAudit.mockRejectedValueOnce(new ApiClientError('network'));
    renderAudit();

    expect(
      await screen.findByText('Could not load the audit log. Try again.'),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    mocks.getAudit.mockResolvedValueOnce({
      entries: [auditFixture({ id: 1, target: 'after-retry' })],
    });
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('after-retry')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('AuditScreen search', () => {
  it('debounces typing and searches the trimmed query on the server', async () => {
    renderAudit();
    await screen.findByText('No admin actions yet.');
    expect(mocks.getAudit).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Search audit log'), {
      target: { value: '  Alice  ' },
    });
    expect(mocks.getAudit).toHaveBeenCalledTimes(1);

    await waitFor(
      () => expect(mocks.getAudit).toHaveBeenCalledTimes(2),
      { timeout: 3_000 },
    );
    expect(mocks.getAudit).toHaveBeenLastCalledWith(200, 'Alice');
  });

  it('searches immediately on submit without a second debounced fetch', async () => {
    const user = userEvent.setup();
    renderAudit();
    await screen.findByText('No admin actions yet.');

    await user.type(screen.getByLabelText('Search audit log'), 'sam');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    expect(mocks.getAudit).toHaveBeenLastCalledWith(200, 'sam');
    await waitFor(() => expect(mocks.getAudit).toHaveBeenCalledTimes(2));
  });

  it('refreshes the current query', async () => {
    const user = userEvent.setup();
    renderAudit();
    await screen.findByText('No admin actions yet.');

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(mocks.getAudit).toHaveBeenCalledTimes(2));
    expect(mocks.getAudit).toHaveBeenLastCalledWith(200, '');
  });

  it('ignores a stale response that resolves after a newer search', async () => {
    const stale = deferred<{ entries: AuditEntry[] }>();
    const fresh = deferred<{ entries: AuditEntry[] }>();

    mocks.getAudit
      .mockResolvedValueOnce({ entries: [] })
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(fresh.promise);

    renderAudit();
    await screen.findByText('No admin actions yet.');

    const input = screen.getByLabelText('Search audit log');
    fireEvent.change(input, { target: { value: 'old' } });
    await waitFor(() => expect(mocks.getAudit).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });

    fireEvent.change(input, { target: { value: 'new' } });
    await waitFor(() => expect(mocks.getAudit).toHaveBeenCalledTimes(3), {
      timeout: 3_000,
    });

    await act(async () => {
      fresh.resolve({ entries: [auditFixture({ id: 2, target: 'fresh' })] });
      await fresh.promise;
    });
    expect(await screen.findByText('fresh')).toBeInTheDocument();

    await act(async () => {
      stale.resolve({ entries: [auditFixture({ id: 1, target: 'stale' })] });
      await stale.promise;
    });

    expect(screen.queryByText('stale')).not.toBeInTheDocument();
    expect(screen.getByText('fresh')).toBeInTheDocument();
  });
});
