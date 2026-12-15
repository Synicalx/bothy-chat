// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InviteSummary, PublicConfig } from '@bothy/shared';
import type { AuditEntry, MemberSummary } from '../api/schemas';
import { ApiClientError } from '../api/transport';

import type { LocalExport } from '../export/export';
import { PushClientError } from '../push/push';
import { renderWithApp, testConfig } from '../test/app-context';
import { SettingsScreen } from './SettingsScreen';

const mocks = vi.hoisted(() => ({
  getPushSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
  unsubscribeFromPush: vi.fn(),
  isPushSupported: vi.fn(),
  isIos: vi.fn(),
  isStandalone: vi.fn(),
  buildLocalExport: vi.fn(),
  downloadLocalExport: vi.fn(),
  clearLocalData: vi.fn(),
  getInvites: vi.fn(),
  createInvite: vi.fn(),
  deleteInvite: vi.fn(),
  getMembers: vi.fn(),
  patchMemberRole: vi.fn(),
  deleteMember: vi.fn(),
  createMemberReset: vi.fn(),
  getAudit: vi.fn(),
}));

vi.mock('../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints')>();
  return {
    ...actual,
    getInvites: mocks.getInvites,
    createInvite: mocks.createInvite,
    deleteInvite: mocks.deleteInvite,
    getMembers: mocks.getMembers,
    patchMemberRole: mocks.patchMemberRole,
    deleteMember: mocks.deleteMember,
    createMemberReset: mocks.createMemberReset,
    getAudit: mocks.getAudit,
  };
});

vi.mock('../push/push', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../push/push')>();
  return {
    ...actual,
    getPushSubscription: mocks.getPushSubscription,
    subscribeToPush: mocks.subscribeToPush,
    unsubscribeFromPush: mocks.unsubscribeFromPush,
    isPushSupported: mocks.isPushSupported,
    isIos: mocks.isIos,
    isStandalone: mocks.isStandalone,
  };
});

vi.mock('../export/export', () => ({
  buildLocalExport: mocks.buildLocalExport,
  downloadLocalExport: mocks.downloadLocalExport,
}));

vi.mock('../db/clear', () => ({
  clearLocalData: mocks.clearLocalData,
}));

const VAPID_KEY = 'A'.repeat(87);

function pushConfig(): PublicConfig {
  return {
    ...testConfig,
    pushEnabled: true,
    vapidPublicKey: VAPID_KEY,
  };
}

function fakeSubscription(): PushSubscription {
  return {
    endpoint: 'https://push.example.test/subscription/abc',
  } as unknown as PushSubscription;
}

function fakeExport(): LocalExport {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-11T10:20:30.000Z',
    serverName: 'Example Chat',
    username: 'alex',
    channels: [],
    members: [],
    messages: [],
    readState: [],
    media: [],
  };
}

function renderSettings(
  overrides: Parameters<typeof renderWithApp>[1] = {},
) {
  return renderWithApp(<SettingsScreen />, {
    config: pushConfig(),
    session: {
      account: { id: 7, username: 'alex', role: 'admin' },
    },
    ...overrides,
  });
}

beforeEach(() => {
  mocks.getPushSubscription.mockReset();
  mocks.subscribeToPush.mockReset();
  mocks.unsubscribeFromPush.mockReset();
  mocks.isPushSupported.mockReset();
  mocks.isIos.mockReset();
  mocks.isStandalone.mockReset();
  mocks.buildLocalExport.mockReset();
  mocks.downloadLocalExport.mockReset();
  mocks.clearLocalData.mockReset();
  mocks.getInvites.mockReset();
  mocks.createInvite.mockReset();
  mocks.deleteInvite.mockReset();
  mocks.getMembers.mockReset();
  mocks.patchMemberRole.mockReset();
  mocks.deleteMember.mockReset();
  mocks.createMemberReset.mockReset();
  mocks.getAudit.mockReset();

  mocks.getPushSubscription.mockResolvedValue(null);
  mocks.subscribeToPush.mockResolvedValue(fakeSubscription());
  mocks.unsubscribeFromPush.mockResolvedValue(undefined);
  mocks.isPushSupported.mockReturnValue(true);
  mocks.isIos.mockReturnValue(false);
  mocks.isStandalone.mockReturnValue(false);
  mocks.buildLocalExport.mockResolvedValue(fakeExport());
  mocks.downloadLocalExport.mockReturnValue(undefined);
  mocks.clearLocalData.mockResolvedValue(undefined);
  mocks.getInvites.mockResolvedValue({ invites: [] });
  mocks.createInvite.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000010',
    code: 'invite-code-once',
    expiresAt: '2026-12-13T09:00:00Z',
  });
  mocks.deleteInvite.mockResolvedValue(undefined);
  mocks.getMembers.mockResolvedValue({ members: [] });
  mocks.patchMemberRole.mockResolvedValue(undefined);
  mocks.deleteMember.mockResolvedValue(undefined);
  mocks.createMemberReset.mockResolvedValue({
    url: `${window.location.origin}/reset#reset-token-once`,
    expiresAt: '2026-12-16T09:00:00Z',
  });
  mocks.getAudit.mockResolvedValue({ entries: [] });
});

const ACTIVE_INVITE_ID = '00000000-0000-4000-8000-000000000001';
const USED_INVITE_ID = '00000000-0000-4000-8000-000000000002';
const REVOKED_INVITE_ID = '00000000-0000-4000-8000-000000000003';
const EXPIRED_INVITE_ID = '00000000-0000-4000-8000-000000000004';
const ONE_TIME_URL = `${window.location.origin}/join#invite-code-once`;

function inviteFixture(
  overrides: Partial<InviteSummary> & { readonly id: string },
): InviteSummary {
  return {
    createdAt: '2026-12-12T09:00:00Z',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    usedBy: null,
    revokedAt: null,
    ...overrides,
  };
}

function inviteStatuses(): readonly InviteSummary[] {
  return [
    inviteFixture({ id: ACTIVE_INVITE_ID }),
    inviteFixture({
      id: USED_INVITE_ID,
      usedBy: 2,
      expiresAt: '2026-12-12T10:00:00Z',
    }),
    inviteFixture({
      id: REVOKED_INVITE_ID,
      revokedAt: '2026-12-12T10:30:00Z',
    }),
    inviteFixture({
      id: EXPIRED_INVITE_ID,
      expiresAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    }),
  ];
}

const SELF_ID = 7;
const ADMIN_ID = 4;
const MEMBER_ID = 2;
const DISABLED_ID = 3;
const RESET_URL = `${window.location.origin}/reset#reset-token-once`;

function memberFixture(
  overrides: Partial<MemberSummary> & { readonly id: number },
): MemberSummary {
  return {
    username: 'sam',
    role: 'member',
    avatarMediaId: null,
    status: 'active',
    ...overrides,
  };
}

/** Deliberately unordered: the section sorts admins first, then username. */
function memberRoster(): readonly MemberSummary[] {
  return [
    memberFixture({ id: MEMBER_ID, username: 'sam', role: 'member' }),
    memberFixture({ id: SELF_ID, username: 'alex', role: 'admin' }),
    memberFixture({
      id: DISABLED_ID,
      username: 'rob',
      role: 'member',
      status: 'disabled',
    }),
    memberFixture({ id: ADMIN_ID, username: 'ada', role: 'admin' }),
  ];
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

describe('SettingsScreen account section', () => {
  it('shows the server, username, and role', () => {
    renderSettings();

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByText('Example Chat').length).toBeGreaterThan(0);
    expect(screen.getByText('alex')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.queryByText(/Bothy/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to chat/i })).toHaveAttribute(
      'href',
      '/chat',
    );
  });

  it('logs out through the app context', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(screen.getByRole('button', { name: 'Log out' }));

    expect(logout).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsScreen invites', () => {
  it('shows the invites section only to admins', async () => {
    renderSettings({
      session: { account: { id: 8, username: 'sam', role: 'member' } },
    });

    expect(
      screen.queryByRole('heading', { name: 'Invites' }),
    ).not.toBeInTheDocument();
    expect(mocks.getInvites).not.toHaveBeenCalled();
  });

  it('lists invites with created, expiry, and status without codes', async () => {
    mocks.getInvites.mockResolvedValue({ invites: inviteStatuses() });
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: 'Invites' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Used')).toBeInTheDocument();
    expect(screen.getByText('Revoked')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getAllByText(/^Created /)).toHaveLength(4);
    expect(screen.getAllByText(/^Expires /)).toHaveLength(4);
    expect(screen.queryByText(/invite-code-once/)).not.toBeInTheDocument();

    const revokeButtons = screen.getAllByRole('button', {
      name: /revoke invite created/i,
    });
    expect(revokeButtons).toHaveLength(1);
  });

  it('creates an invite with a duration in hours and a fresh code', async () => {
    const user = userEvent.setup();
    renderSettings();

    await screen.findByText('No invites yet.');
    const hours = screen.getByLabelText('Duration (hours)');
    expect(hours).toHaveValue(24);

    await user.clear(hours);
    await user.type(hours, '12');
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create invite' }));

    await waitFor(() =>
      expect(mocks.createInvite).toHaveBeenCalledWith(
        { expiresInHours: 12 },
        '123456',
      ),
    );
    expect(await screen.findByText(ONE_TIME_URL)).toBeInTheDocument();
    expect(
      screen.getByText(/shown once and will not be shown again/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Authenticator code')).toHaveValue('');
    await waitFor(() => expect(mocks.getInvites).toHaveBeenCalledTimes(2));
  });

  it('copies the one-time invite link', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderSettings();

    await screen.findByText('No invites yet.');
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create invite' }));

    await user.click(await screen.findByRole('button', { name: 'Copy link' }));

    expect(writeText).toHaveBeenCalledWith(ONE_TIME_URL);
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
  });

  it('validates the duration and authenticator code before submitting', async () => {
    const user = userEvent.setup();
    renderSettings();

    await screen.findByText('No invites yet.');
    const hours = screen.getByLabelText('Duration (hours)');
    await user.clear(hours);
    await user.type(hours, '25');
    await user.type(screen.getByLabelText('Authenticator code'), '123');
    await user.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(mocks.createInvite).not.toHaveBeenCalled();
    expect(
      screen.getByText('Enter a whole number from 1 to 24.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Enter the 6-digit code.')).toBeInTheDocument();
  });

  const createErrors = [
    ['totp_required', 'Enter your authenticator code.'],
    ['invalid_credentials', 'Code is incorrect.'],
    ['rate_limited', 'Too many attempts. Try again shortly.'],
    ['internal', 'Could not create the invite. Try again.'],
  ] as const;

  it.each(createErrors)('maps %s to a safe invite error', async (code, message) => {
    const user = userEvent.setup();
    mocks.createInvite.mockRejectedValueOnce(
      new ApiClientError('api', code),
    );
    renderSettings();

    await screen.findByText('No invites yet.');
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText(/invite-code-once/)).not.toBeInTheDocument();
  });

  it('revokes an unused invite and refreshes the list', async () => {
    const user = userEvent.setup();
    mocks.getInvites
      .mockResolvedValueOnce({
        invites: [inviteFixture({ id: ACTIVE_INVITE_ID })],
      })
      .mockResolvedValueOnce({
        invites: [
          inviteFixture({
            id: ACTIVE_INVITE_ID,
            revokedAt: new Date().toISOString(),
          }),
        ],
      });
    renderSettings();

    await user.click(
      await screen.findByRole('button', { name: /revoke invite created/i }),
    );

    expect(mocks.deleteInvite).toHaveBeenCalledWith(ACTIVE_INVITE_ID);
    expect(await screen.findByText('Revoked')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /revoke invite created/i }),
    ).not.toBeInTheDocument();
  });

  it('shows a safe error when revoking fails', async () => {
    const user = userEvent.setup();
    mocks.getInvites.mockResolvedValue({
      invites: [inviteFixture({ id: ACTIVE_INVITE_ID })],
    });
    mocks.deleteInvite.mockRejectedValueOnce(
      new ApiClientError('api', 'conflict'),
    );
    renderSettings();

    await user.click(
      await screen.findByRole('button', { name: /revoke invite created/i }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not revoke the invite. Try again.',
    );
  });
});

describe('SettingsScreen members', () => {
  it('shows Members and Audit log only to admins', async () => {
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    expect(
      await screen.findByRole('heading', { name: 'Members' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Audit log' }),
    ).toBeInTheDocument();
    expect(mocks.getMembers).toHaveBeenCalledTimes(1);
    expect(mocks.getAudit).toHaveBeenCalledWith(100);
  });

  it('hides member management and the audit log from members', () => {
    renderSettings({
      session: { account: { id: 8, username: 'sam', role: 'member' } },
    });

    expect(
      screen.queryByRole('heading', { name: 'Members' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Audit log' }),
    ).not.toBeInTheDocument();
    expect(mocks.getMembers).not.toHaveBeenCalled();
    expect(mocks.getAudit).not.toHaveBeenCalled();
  });

  it('sorts admins first and tags self, admin, and removed rows', async () => {
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    const list = await screen.findByRole('list', { name: 'Members' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(within(itemAt(rows, 0)).getByText('ada')).toBeInTheDocument();
    expect(within(itemAt(rows, 1)).getByText('alex')).toBeInTheDocument();
    expect(within(itemAt(rows, 2)).getByText('rob')).toBeInTheDocument();
    expect(within(itemAt(rows, 3)).getByText('sam')).toBeInTheDocument();
    expect(within(list).getAllByText('admin')).toHaveLength(2);
    expect(within(list).getByText('you')).toBeInTheDocument();
    expect(within(list).getByText('removed')).toBeInTheDocument();
  });

  it('offers actions on active other members only', async () => {
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    expect(
      await screen.findByRole('button', { name: 'Promote sam' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reset password for sam' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove sam' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Demote ada' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Demote alex' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /rob/i }),
    ).not.toBeInTheDocument();
  });

  it('promotes a member with a fresh authenticator code and refreshes', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Promote sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Promote sam?' });
    const code = within(dialog).getByLabelText('Authenticator code');
    expect(code).toHaveFocus();
    expect(within(dialog).getByText(/grants admin access/i)).toBeInTheDocument();

    await user.type(code, '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Promote' }));

    await waitFor(() =>
      expect(mocks.patchMemberRole).toHaveBeenCalledWith(
        MEMBER_ID,
        'admin',
        '123456',
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledTimes(2));
    expect(mocks.getAudit).toHaveBeenCalledTimes(2);
  });

  it('demotes an admin with a fresh authenticator code', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Demote ada' }));
    const dialog = screen.getByRole('dialog', { name: 'Demote ada?' });
    expect(within(dialog).getByText(/removes admin access/i)).toBeInTheDocument();

    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '654321',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Demote' }));

    await waitFor(() =>
      expect(mocks.patchMemberRole).toHaveBeenCalledWith(
        ADMIN_ID,
        'member',
        '654321',
      ),
    );
  });

  it('creates a one-time reset link, shows it once, and copies it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    expect(screen.queryByText(RESET_URL)).not.toBeInTheDocument();
    await user.click(
      await screen.findByRole('button', { name: 'Reset password for sam' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: "Reset sam's password?",
    });
    expect(within(dialog).getByText(/one-time link/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/remove it instead/i)).toBeInTheDocument();

    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Create reset link' }),
    );

    await waitFor(() =>
      expect(mocks.createMemberReset).toHaveBeenCalledWith(MEMBER_ID, '123456'),
    );
    expect(await screen.findByText(RESET_URL)).toBeInTheDocument();
    expect(
      screen.getByText(/shown once and will not be shown again/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/It expires/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(RESET_URL);
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
  });

  it('removes a member with the exact warning and a danger confirm', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Remove sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove sam?' });
    expect(
      within(dialog).getByText(
        'They keep the messages they already have. New messages will no longer be readable to them.',
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/sessions and push subscriptions end immediately/i),
    ).toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Remove' });
    expect(confirm).toHaveClass('button-danger');

    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(confirm);

    await waitFor(() =>
      expect(mocks.deleteMember).toHaveBeenCalledWith(MEMBER_ID, '123456'),
    );
  });

  it('does not call an endpoint with a malformed authenticator code', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Promote sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Promote sam?' });
    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Promote' }));

    expect(mocks.patchMemberRole).not.toHaveBeenCalled();
    expect(
      within(dialog).getByText('Enter the 6-digit code.'),
    ).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
  });

  const memberErrors = [
    ['totp_required', 'Enter your authenticator code.'],
    ['invalid_credentials', 'Code is incorrect.'],
    ['rate_limited', 'Too many attempts. Try again shortly.'],
    ['last_admin', "You can't remove or demote the final admin."],
    ['bad_request', "You can't do that to your own account."],
    ['not_found', 'That member no longer exists.'],
  ] as const;

  it.each(memberErrors)('maps %s to a safe member error', async (code, message) => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    mocks.patchMemberRole.mockRejectedValueOnce(
      new ApiClientError('api', code),
    );
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Promote sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Promote sam?' });
    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Promote' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(
      screen.getByRole('dialog', { name: 'Promote sam?' }),
    ).toBeInTheDocument();
  });

  it('refreshes the member list when the target no longer exists', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    mocks.patchMemberRole.mockRejectedValueOnce(
      new ApiClientError('api', 'not_found'),
    );
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Promote sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Promote sam?' });
    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Promote' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That member no longer exists.',
    );
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledTimes(2));
  });

  it('shows a safe message on a network failure', async () => {
    const user = userEvent.setup();
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
    mocks.deleteMember.mockRejectedValueOnce(new ApiClientError('network'));
    renderSettings();

    await user.click(await screen.findByRole('button', { name: 'Remove sam' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove sam?' });
    await user.type(
      within(dialog).getByLabelText('Authenticator code'),
      '123456',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not remove the member. Try again.',
    );
  });

  it('renders the audit log newest first with human labels and no secrets', async () => {
    mocks.getMembers.mockResolvedValue({ members: memberRoster() });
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
      ],
    });
    renderSettings();

    const list = await screen.findByRole('list', { name: 'Audit log' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(itemAt(rows, 0)).getByText('Changed role')).toBeInTheDocument();
    expect(within(itemAt(rows, 0)).getByText('alex')).toBeInTheDocument();
    expect(within(itemAt(rows, 0)).getByText('sam')).toBeInTheDocument();
    expect(within(itemAt(rows, 1)).getByText('Created channel')).toBeInTheDocument();
    expect(within(itemAt(rows, 2)).getByText('custom.action')).toBeInTheDocument();
    expect(list.querySelectorAll('time')).toHaveLength(3);
    expect(screen.queryByText(/reset-token-once/)).not.toBeInTheDocument();
    expect(screen.queryByText(/123456/)).not.toBeInTheDocument();
  });

  it('shows empty member and audit states', async () => {
    renderSettings();

    expect(await screen.findByText('No members yet.')).toBeInTheDocument();
    expect(await screen.findByText('No admin actions yet.')).toBeInTheDocument();
  });

  it('shows safe load errors for members and the audit log', async () => {
    mocks.getMembers.mockRejectedValueOnce(new ApiClientError('network'));
    mocks.getAudit.mockRejectedValueOnce(new ApiClientError('network'));
    renderSettings();

    expect(
      await screen.findByText('Could not load members. Try again.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Could not load the audit log. Try again.'),
    ).toBeInTheDocument();
  });

  it('shows loading states while members and audit load', () => {
    mocks.getMembers.mockReturnValue(new Promise<never>(() => undefined));
    mocks.getAudit.mockReturnValue(new Promise<never>(() => undefined));
    renderSettings();

    expect(screen.getByText('Loading members…')).toBeInTheDocument();
    expect(screen.getByText('Loading audit log…')).toBeInTheDocument();
  });
});

describe('SettingsScreen notifications', () => {
  it('hides the section when the instance has no push config', () => {
    renderSettings({ config: testConfig });

    expect(
      screen.queryByRole('heading', { name: 'Notifications' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows a sentence instead of a control in an unsupported browser', () => {
    mocks.isPushSupported.mockReturnValue(false);

    renderSettings();

    expect(
      screen.getByText('This browser does not support notifications.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows install instructions on iOS before installation', () => {
    mocks.isIos.mockReturnValue(true);
    mocks.isStandalone.mockReturnValue(false);

    renderSettings();

    expect(
      screen.getByText(/tap share, then add to home screen/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(mocks.getPushSubscription).not.toHaveBeenCalled();
  });

  it('offers the toggle on an installed iOS app', async () => {
    mocks.isIos.mockReturnValue(true);
    mocks.isStandalone.mockReturnValue(true);

    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('subscribes when switched on', async () => {
    const user = userEvent.setup();
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);

    expect(mocks.subscribeToPush).toHaveBeenCalledWith(VAPID_KEY);
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'true'),
    );
    expect(
      screen.getByText('Notifications are on for this device.'),
    ).toBeInTheDocument();
  });

  it('unsubscribes when switched off', async () => {
    const user = userEvent.setup();
    mocks.getPushSubscription.mockResolvedValue(fakeSubscription());
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));

    await user.click(toggle);

    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'false'),
    );
  });

  it('shows a safe error when permission is denied', async () => {
    const user = userEvent.setup();
    mocks.subscribeToPush.mockRejectedValue(
      new PushClientError('permission_denied'),
    );
    renderSettings();

    const toggle = screen.getByRole('switch', {
      name: 'Push notifications on this device',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /allow them in your browser settings/i,
    );
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});

describe('SettingsScreen export', () => {
  it('warns that the file is unencrypted and waits for confirmation', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    expect(within(dialog).getByText(/not encrypted/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/cached media file/i)).toBeInTheDocument();
    expect(mocks.buildLocalExport).not.toHaveBeenCalled();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.buildLocalExport).not.toHaveBeenCalled();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });

  it('builds and downloads the export after confirmation', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(
      within(dialog).getByRole('button', { name: 'Download export' }),
    );

    await waitFor(() =>
      expect(mocks.buildLocalExport).toHaveBeenCalledWith({
        serverName: 'Example Chat',
        username: 'alex',
      }),
    );
    expect(mocks.downloadLocalExport).toHaveBeenCalledTimes(1);
    expect(mocks.downloadLocalExport.mock.calls[0]?.[0]).toMatchObject({
      schemaVersion: 1,
      username: 'alex',
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(
      screen.getByText(/export downloaded\. the file is not encrypted/i),
    ).toBeInTheDocument();
  });

  it('shows a safe error and keeps the dialog open when the build fails', async () => {
    const user = userEvent.setup();
    mocks.buildLocalExport.mockRejectedValue(new Error('quota exceeded'));
    renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Export this device' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Export this device?' });
    await user.click(
      within(dialog).getByRole('button', { name: 'Download export' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not create the export/i,
    );
    expect(
      screen.getByRole('dialog', { name: 'Export this device?' }),
    ).toBeInTheDocument();
    expect(mocks.downloadLocalExport).not.toHaveBeenCalled();
  });
});

describe('SettingsScreen clear this device', () => {
  it('requires confirmation before clearing or logging out', async () => {
    const user = userEvent.setup();
    const { context } = renderSettings();

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );

    expect(
      screen.getByRole('dialog', { name: 'Log out and clear this device?' }),
    ).toBeInTheDocument();
    expect(mocks.unsubscribeFromPush).not.toHaveBeenCalled();
    expect(mocks.clearLocalData).not.toHaveBeenCalled();
    expect(context.logout).not.toHaveBeenCalled();
  });

  it('unsubscribes push, clears local data, then logs out', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    await waitFor(() => expect(mocks.clearLocalData).toHaveBeenCalledTimes(1));
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribeFromPush.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.clearLocalData.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.clearLocalData.mock.invocationCallOrder[0]).toBeLessThan(
      logout.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('still clears and logs out when the push unsubscribe fails', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    const setFlash = vi.fn();
    mocks.unsubscribeFromPush.mockRejectedValue(
      new PushClientError('server_failed'),
    );
    renderSettings({ logout, setFlash });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(mocks.clearLocalData).toHaveBeenCalledTimes(1);
    expect(setFlash).toHaveBeenCalledWith(
      expect.stringMatching(/notifications could not be turned off/i),
    );
  });

  it('leaves data intact when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.unsubscribeFromPush).not.toHaveBeenCalled();
    expect(mocks.clearLocalData).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  it('shows a safe error and does not log out when clearing fails', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => undefined);
    mocks.clearLocalData.mockRejectedValue(new Error('database blocked'));
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not clear this device/i,
    );
    expect(mocks.unsubscribeFromPush).toHaveBeenCalledTimes(1);
    expect(logout).not.toHaveBeenCalled();
    expect(
      screen.getByRole('dialog', { name: 'Log out and clear this device?' }),
    ).toBeInTheDocument();
  });

  it('reports a safe message when logout fails after clearing', async () => {
    const user = userEvent.setup();
    const logout = vi.fn(async () => {
      throw new Error('network down');
    });
    renderSettings({ logout });

    await user.click(
      screen.getByRole('button', { name: 'Log out and clear this device' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Log out and clear this device?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Log out and clear' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /this device was cleared, but signing out failed/i,
    );
    expect(mocks.clearLocalData).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
