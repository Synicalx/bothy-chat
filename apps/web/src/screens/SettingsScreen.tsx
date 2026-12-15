// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { InviteSummary } from '@bothy/shared';
import {
  INVITE_MAX_HOURS,
  INVITE_MIN_HOURS,
  INVITE_TTL_HOURS,
  TOTP_DIGITS,
} from '@bothy/shared/config';

import {
  createInvite,
  createMemberReset,
  deleteInvite,
  deleteMember,
  getAudit,
  getInvites,
  getMembers,
  patchMemberRole,
} from '../api/endpoints';
import type { AccountRole, AuditEntry, MemberSummary } from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { AppLink } from '../components/AppLink';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Dialog } from '../components/Drawer';
import { TextField } from '../components/Form';
import { clearLocalData } from '../db/clear';
import { buildLocalExport, downloadLocalExport } from '../export/export';
import {
  getPushSubscription,
  isIos,
  isPushSupported,
  isStandalone,
  PushClientError,
  subscribeToPush,
  unsubscribeFromPush,
  type PushClientErrorCode,
} from '../push/push';
import { useApp } from '../state/app';
import { totpCodeError } from './validation';

type PushState = 'checking' | 'subscribed' | 'unsubscribed';
type SettingsDialog = 'export' | 'clear' | null;

type MemberDialogKind = 'role' | 'reset' | 'remove';

type MemberDialogState =
  | {
      readonly kind: 'role';
      readonly member: MemberSummary;
      readonly nextRole: AccountRole;
    }
  | { readonly kind: 'reset'; readonly member: MemberSummary }
  | { readonly kind: 'remove'; readonly member: MemberSummary };

interface ResetLinkState {
  readonly url: string;
  readonly expiresAt: string;
  readonly username: string;
}

type InviteStatus = 'active' | 'used' | 'revoked' | 'expired';

const INVITE_STATUS_LABEL: Readonly<Record<InviteStatus, string>> = {
  active: 'Active',
  used: 'Used',
  revoked: 'Revoked',
  expired: 'Expired',
};

const INVITE_LOAD_ERROR_TEXT = 'Could not load invites. Try again.';
const INVITE_CREATE_ERROR_TEXT = 'Could not create the invite. Try again.';
const INVITE_REVOKE_ERROR_TEXT = 'Could not revoke the invite. Try again.';
const INVITE_TOTP_MISSING_TEXT = 'Enter your authenticator code.';
const INVITE_TOTP_INVALID_TEXT = 'Code is incorrect.';
const INVITE_RATE_LIMITED_TEXT = 'Too many attempts. Try again shortly.';

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatWhen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : DATE_FORMAT.format(date);
}

function inviteStatus(invite: InviteSummary, now: number): InviteStatus {
  if (invite.usedBy !== null) {
    return 'used';
  }
  if (invite.revokedAt !== null) {
    return 'revoked';
  }
  const expiresAt = new Date(invite.expiresAt).getTime();
  if (Number.isNaN(expiresAt) || expiresAt <= now) {
    return 'expired';
  }
  return 'active';
}

function inviteCreateErrorText(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.code === 'totp_required') {
      return INVITE_TOTP_MISSING_TEXT;
    }
    if (error.code === 'invalid_credentials') {
      return INVITE_TOTP_INVALID_TEXT;
    }
    if (error.code === 'rate_limited') {
      return INVITE_RATE_LIMITED_TEXT;
    }
  }
  return INVITE_CREATE_ERROR_TEXT;
}

function inviteRevokeErrorText(error: unknown): string {
  if (error instanceof ApiClientError && error.code === 'rate_limited') {
    return INVITE_RATE_LIMITED_TEXT;
  }
  return INVITE_REVOKE_ERROR_TEXT;
}

function createInviteUrl(code: string): string {
  return `${window.location.origin}/join#${code}`;
}

const MEMBER_LOAD_ERROR_TEXT = 'Could not load members. Try again.';
const AUDIT_LOAD_ERROR_TEXT = 'Could not load the audit log. Try again.';
const MEMBER_TOTP_MISSING_TEXT = 'Enter your authenticator code.';
const MEMBER_TOTP_INVALID_TEXT = 'Code is incorrect.';
const MEMBER_RATE_LIMITED_TEXT = 'Too many attempts. Try again shortly.';
const MEMBER_LAST_ADMIN_TEXT = "You can't remove or demote the final admin.";
const MEMBER_SELF_TEXT = "You can't do that to your own account.";
const MEMBER_GONE_TEXT = 'That member no longer exists.';

const MEMBER_FALLBACK_TEXT: Readonly<Record<MemberDialogKind, string>> = {
  role: 'Could not change the role. Try again.',
  reset: 'Could not create the reset link. Try again.',
  remove: 'Could not remove the member. Try again.',
};

function memberActionErrorText(error: unknown, kind: MemberDialogKind): string {
  if (error instanceof ApiClientError) {
    if (error.code === 'totp_required') {
      return MEMBER_TOTP_MISSING_TEXT;
    }
    if (error.code === 'invalid_credentials') {
      return MEMBER_TOTP_INVALID_TEXT;
    }
    if (error.code === 'rate_limited') {
      return MEMBER_RATE_LIMITED_TEXT;
    }
    if (error.code === 'last_admin') {
      return MEMBER_LAST_ADMIN_TEXT;
    }
    if (error.code === 'bad_request') {
      return MEMBER_SELF_TEXT;
    }
    if (error.code === 'not_found') {
      return MEMBER_GONE_TEXT;
    }
  }
  return MEMBER_FALLBACK_TEXT[kind];
}

function memberDialogTitle(action: MemberDialogState): string {
  const name = action.member.username;
  if (action.kind === 'role') {
    return action.nextRole === 'admin' ? `Promote ${name}?` : `Demote ${name}?`;
  }
  if (action.kind === 'reset') {
    return `Reset ${name}'s password?`;
  }
  return `Remove ${name}?`;
}

function memberConfirmLabel(action: MemberDialogState): string {
  if (action.kind === 'role') {
    return action.nextRole === 'admin' ? 'Promote' : 'Demote';
  }
  if (action.kind === 'reset') {
    return 'Create reset link';
  }
  return 'Remove';
}

function memberBusyLabel(action: MemberDialogState): string {
  if (action.kind === 'role') {
    return action.nextRole === 'admin' ? 'Promoting…' : 'Demoting…';
  }
  if (action.kind === 'reset') {
    return 'Creating link…';
  }
  return 'Removing…';
}

function byMemberDisplayOrder(left: MemberSummary, right: MemberSummary): number {
  if (left.role !== right.role) {
    return left.role === 'admin' ? -1 : 1;
  }
  return left.username.localeCompare(right.username);
}

const AUDIT_ACTION_LABEL: Readonly<Record<string, string>> = {
  'channel.create': 'Created channel',
  'channel.patch': 'Updated channel',
  'invite.create': 'Created invite',
  'invite.revoke': 'Revoked invite',
  'member.remove': 'Removed member',
  'member.reset': 'Created reset link',
  'member.role': 'Changed role',
};

function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] ?? action;
}

/** Placeholder for an audit row whose account no longer exists. */
function auditActor(actor: string): string {
  return actor === '' ? 'Unknown admin' : actor;
}

const PUSH_ERROR_TEXT: Readonly<Record<PushClientErrorCode, string>> = {
  unsupported: 'This browser does not support notifications.',
  permission_denied:
    'Notifications are blocked. Allow them in your browser settings, then try again.',
  subscribe_failed: 'Could not enable notifications on this device. Try again.',
  server_failed: 'The server could not save this device. Try again.',
};

const UNSUPPORTED_TEXT = 'This browser does not support notifications.';

const IOS_INSTALL_TEXT =
  'On iPhone and iPad, install this app first: tap Share, then Add to Home Screen. Then enable notifications here.';

const PUSH_PRIVACY_NOTE =
  'Notifications never include message text. The server sends an empty signal and the app shows a generic alert.';

const EXPORT_ERROR_TEXT =
  'Could not create the export on this device. Try again.';
const EXPORT_DONE_TEXT =
  'Export downloaded. The file is not encrypted, so keep it somewhere safe.';
const CLEAR_ERROR_TEXT =
  'Could not clear this device. Nothing was removed. Try again.';
const CLEAR_LOGOUT_ERROR_TEXT =
  'This device was cleared, but signing out failed. Try again.';
const CLEAR_PUSH_WARNING_TEXT =
  'This device was cleared, but notifications could not be turned off here. You can turn them off in your browser settings.';

function pushErrorText(error: unknown): string {
  if (error instanceof PushClientError) {
    return PUSH_ERROR_TEXT[error.code];
  }
  return 'Could not update notifications on this device. Try again.';
}

/**
 * Read-only account details, this device's notification opt-in, a local
 * plaintext export, and a full local-data wipe. Nothing here changes the
 * account on the server except the ordinary logout request.
 */
export function SettingsScreen() {
  const { config, session, logout, setFlash } = useApp();

  const [pushState, setPushState] = useState<PushState>('checking');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [dialog, setDialog] = useState<SettingsDialog>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const isAdmin = session?.account.role === 'admin';
  const [invites, setInvites] = useState<readonly InviteSummary[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(false);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [inviteHours, setInviteHours] = useState(String(INVITE_TTL_HOURS));
  const [inviteTotpCode, setInviteTotpCode] = useState('');
  const [inviteFieldErrors, setInviteFieldErrors] = useState<{
    readonly hours?: string;
    readonly code?: string;
  }>({});
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [inviteCopyStatus, setInviteCopyStatus] = useState<string | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [members, setMembers] = useState<readonly MemberSummary[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<readonly AuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [memberDialog, setMemberDialog] = useState<MemberDialogState | null>(null);
  const [memberCode, setMemberCode] = useState('');
  const [memberFieldError, setMemberFieldError] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberBusy, setMemberBusy] = useState(false);
  const [resetLink, setResetLink] = useState<ResetLinkState | null>(null);
  const [resetCopyStatus, setResetCopyStatus] = useState<string | null>(null);

  const pushPublicKey =
    config.pushEnabled && config.vapidPublicKey !== undefined
      ? config.vapidPublicKey
      : null;
  const supported = isPushSupported();
  const iosNeedsInstall = isIos() && !isStandalone();
  const canToggle = pushPublicKey !== null && supported && !iosNeedsInstall;

  useEffect(() => {
    if (!canToggle) {
      return undefined;
    }

    let active = true;

    getPushSubscription()
      .then((subscription) => {
        if (active) {
          setPushState(subscription === null ? 'unsubscribed' : 'subscribed');
        }
      })
      .catch(() => {
        if (active) {
          setPushState('unsubscribed');
          setPushError('Could not read this device’s notification state.');
        }
      });

    return () => {
      active = false;
    };
  }, [canToggle]);

  const loadInvites = useCallback(async (): Promise<void> => {
    setInvitesLoading(true);
    try {
      const result = await getInvites();
      setInvites(result.invites);
      setInvitesError(null);
    } catch {
      setInvitesError(INVITE_LOAD_ERROR_TEXT);
    } finally {
      setInvitesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin) {
      return undefined;
    }

    void loadInvites();
    return undefined;
  }, [isAdmin, loadInvites]);

  const loadMembers = useCallback(async (): Promise<void> => {
    setMembersLoading(true);
    try {
      const result = await getMembers();
      setMembers(result.members);
      setMembersError(null);
    } catch {
      setMembersError(MEMBER_LOAD_ERROR_TEXT);
    } finally {
      setMembersLoading(false);
    }
  }, []);

  const loadAudit = useCallback(async (): Promise<void> => {
    setAuditLoading(true);
    try {
      const result = await getAudit(100);
      setAuditEntries(result.entries);
      setAuditError(null);
    } catch {
      setAuditError(AUDIT_LOAD_ERROR_TEXT);
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const refreshAdminData = useCallback(async (): Promise<void> => {
    await Promise.all([loadMembers(), loadAudit()]);
  }, [loadAudit, loadMembers]);

  useEffect(() => {
    if (!isAdmin) {
      return undefined;
    }

    void loadMembers();
    void loadAudit();
    return undefined;
  }, [isAdmin, loadAudit, loadMembers]);

  const handleToggle = useCallback(async (): Promise<void> => {
    if (pushPublicKey === null || pushBusy) {
      return;
    }

    setPushBusy(true);
    setPushError(null);

    try {
      if (pushState === 'subscribed') {
        await unsubscribeFromPush();
        setPushState('unsubscribed');
      } else {
        await subscribeToPush(pushPublicKey);
        setPushState('subscribed');
      }
    } catch (error) {
      setPushError(pushErrorText(error));
      try {
        const subscription = await getPushSubscription();
        setPushState(subscription === null ? 'unsubscribed' : 'subscribed');
      } catch {
        setPushState('unsubscribed');
      }
    } finally {
      setPushBusy(false);
    }
  }, [pushBusy, pushPublicKey, pushState]);

  const handleLogout = useCallback(async (): Promise<void> => {
    setLogoutBusy(true);
    try {
      await logout();
    } finally {
      setLogoutBusy(false);
    }
  }, [logout]);

  const openExport = useCallback((): void => {
    setExportError(null);
    setExportNotice(null);
    setDialog('export');
  }, []);

  const closeExport = useCallback((): void => {
    setDialog(null);
    setExportError(null);
  }, []);

  const handleExport = useCallback(async (): Promise<void> => {
    if (session === null || exportBusy) {
      return;
    }

    setExportBusy(true);
    setExportError(null);

    try {
      const exportDocument = await buildLocalExport({
        serverName: config.serverName,
        username: session.account.username,
      });
      downloadLocalExport(exportDocument);
      setDialog(null);
      setExportNotice(EXPORT_DONE_TEXT);
    } catch {
      setExportError(EXPORT_ERROR_TEXT);
    } finally {
      setExportBusy(false);
    }
  }, [config.serverName, exportBusy, session]);

  const openClear = useCallback((): void => {
    setClearError(null);
    setDialog('clear');
  }, []);

  const closeClear = useCallback((): void => {
    setDialog(null);
    setClearError(null);
  }, []);

  const handleClearDevice = useCallback(async (): Promise<void> => {
    if (clearBusy) {
      return;
    }

    setClearBusy(true);
    setClearError(null);

    // Stop this device receiving pushes before its local state and session go
    // away. This is best effort: a push failure must not block the wipe.
    let pushUnsubscribeFailed = false;
    try {
      await unsubscribeFromPush();
    } catch {
      pushUnsubscribeFailed = true;
    }

    try {
      await clearLocalData();
    } catch {
      setClearError(CLEAR_ERROR_TEXT);
      setClearBusy(false);
      return;
    }

    try {
      await logout();
    } catch {
      setClearError(CLEAR_LOGOUT_ERROR_TEXT);
      setClearBusy(false);
      return;
    }

    if (pushUnsubscribeFailed) {
      // Logout routes to the login screen, which is where this notice shows.
      setFlash(CLEAR_PUSH_WARNING_TEXT);
    }
  }, [clearBusy, logout, setFlash]);

  const handleCreateInvite = useCallback(
    async (event: FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (!isAdmin || inviteBusy) {
        return;
      }

      const hours = Number(inviteHours);
      const nextErrors = {
        hours:
          Number.isInteger(hours) &&
          hours >= INVITE_MIN_HOURS &&
          hours <= INVITE_MAX_HOURS
            ? undefined
            : `Enter a whole number from ${INVITE_MIN_HOURS} to ${INVITE_MAX_HOURS}.`,
        code: totpCodeError(inviteTotpCode) ?? undefined,
      };

      setInviteFieldErrors(nextErrors);
      setInviteError(null);

      if (Object.values(nextErrors).some((value) => value !== undefined)) {
        return;
      }

      setInviteBusy(true);
      try {
        const created = await createInvite(
          { expiresInHours: hours },
          inviteTotpCode,
        );
        setCreatedInviteUrl(createInviteUrl(created.code));
        setInviteCopyStatus(null);
        setInviteTotpCode('');
        setInviteFieldErrors({});
        await Promise.all([loadInvites(), loadAudit()]);
      } catch (error) {
        setInviteError(inviteCreateErrorText(error));
      } finally {
        setInviteBusy(false);
      }
    },
    [
      inviteBusy,
      inviteHours,
      inviteTotpCode,
      isAdmin,
      loadAudit,
      loadInvites,
    ],
  );

  const handleCopyInviteUrl = useCallback(async (): Promise<void> => {
    if (createdInviteUrl === null) {
      return;
    }

    try {
      await navigator.clipboard.writeText(createdInviteUrl);
      setInviteCopyStatus('Link copied.');
    } catch {
      setInviteCopyStatus('Could not copy. Select the link and copy it manually.');
    }
  }, [createdInviteUrl]);

  const handleRevokeInvite = useCallback(
    async (invite: InviteSummary): Promise<void> => {
      if (revokingInviteId !== null) {
        return;
      }

      setRevokingInviteId(invite.id);
      setRevokeError(null);
      try {
        await deleteInvite(invite.id);
        await Promise.all([loadInvites(), loadAudit()]);
      } catch (error) {
        setRevokeError(inviteRevokeErrorText(error));
      } finally {
        setRevokingInviteId(null);
      }
    },
    [loadAudit, loadInvites, revokingInviteId],
  );

  const openMemberDialog = useCallback((action: MemberDialogState): void => {
    setMemberDialog(action);
    setMemberCode('');
    setMemberFieldError(null);
    setMemberError(null);
  }, []);

  const closeMemberDialog = useCallback((): void => {
    if (memberBusy) {
      return;
    }
    setMemberDialog(null);
    setMemberCode('');
    setMemberFieldError(null);
    setMemberError(null);
  }, [memberBusy]);

  const handleMemberConfirm = useCallback(async (): Promise<void> => {
    const action = memberDialog;
    if (action === null || memberBusy) {
      return;
    }

    const codeError = totpCodeError(memberCode);
    setMemberFieldError(codeError);
    setMemberError(null);
    if (codeError !== null) {
      return;
    }

    setMemberBusy(true);
    try {
      if (action.kind === 'role') {
        await patchMemberRole(action.member.id, action.nextRole, memberCode);
      } else if (action.kind === 'reset') {
        const created = await createMemberReset(action.member.id, memberCode);
        setResetLink({
          url: created.url,
          expiresAt: created.expiresAt,
          username: action.member.username,
        });
        setResetCopyStatus(null);
      } else {
        await deleteMember(action.member.id, memberCode);
        if (resetLink?.username === action.member.username) {
          setResetLink(null);
          setResetCopyStatus(null);
        }
      }

      setMemberDialog(null);
      setMemberCode('');
      setMemberFieldError(null);
      setMemberError(null);
      await refreshAdminData();
    } catch (error) {
      setMemberError(memberActionErrorText(error, action.kind));
      if (error instanceof ApiClientError && error.code === 'not_found') {
        await refreshAdminData();
      }
    } finally {
      setMemberBusy(false);
    }
  }, [
    memberBusy,
    memberCode,
    memberDialog,
    refreshAdminData,
    resetLink,
  ]);

  const handleCopyResetUrl = useCallback(async (): Promise<void> => {
    if (resetLink === null) {
      return;
    }

    try {
      await navigator.clipboard.writeText(resetLink.url);
      setResetCopyStatus('Link copied.');
    } catch {
      setResetCopyStatus('Could not copy. Select the link and copy it manually.');
    }
  }, [resetLink]);

  if (session === null) {
    return null;
  }

  const currentAccountId = session.account.id;
  const orderedMembers = [...members].sort(byMemberDisplayOrder);
  const subscribed = pushState === 'subscribed';
  const toggleDisabled = pushBusy || pushState === 'checking';

  return (
    <section className="card settings-card" aria-labelledby="settings-title">
      <header className="settings-header">
        <AppLink href="/chat" className="settings-back">
          ← Back to chat
        </AppLink>
        <p className="product">{config.serverName}</p>
        <h1 id="settings-title">Settings</h1>
      </header>

      <section className="settings-section" aria-labelledby="settings-account-title">
        <h2 id="settings-account-title">Account</h2>
        <dl className="settings-details">
          <div className="settings-detail">
            <dt>Server</dt>
            <dd>{config.serverName}</dd>
          </div>
          <div className="settings-detail">
            <dt>Username</dt>
            <dd>{session.account.username}</dd>
          </div>
          <div className="settings-detail">
            <dt>Role</dt>
            <dd>{session.account.role === 'admin' ? 'Admin' : 'Member'}</dd>
          </div>
        </dl>
        <button
          type="button"
          className="button-secondary settings-logout"
          onClick={() => void handleLogout()}
          disabled={logoutBusy}
        >
          {logoutBusy ? 'Logging out…' : 'Log out'}
        </button>
      </section>

      {isAdmin && (
        <section
          id="settings-members"
          className="settings-section"
          aria-labelledby="settings-members-title"
        >
          <h2 id="settings-members-title">Members</h2>
          <p className="settings-description">
            Member changes require a fresh authenticator code.
          </p>

          {resetLink !== null && (
            <div className="invite-created settings-reset-created">
              <p className="settings-toggle-title">
                Password reset link for {resetLink.username}
              </p>
              <p className="settings-note">
                Copy this link now. It is shown once and will not be shown again.
                It expires {formatWhen(resetLink.expiresAt)}.
              </p>
              <div className="invite-url-row">
                <code className="invite-url">{resetLink.url}</code>
                <button
                  type="button"
                  className="button-secondary invite-copy"
                  onClick={() => void handleCopyResetUrl()}
                >
                  Copy link
                </button>
              </div>
              {resetCopyStatus !== null && (
                <p className="settings-toggle-status" role="status">
                  {resetCopyStatus}
                </p>
              )}
              <p className="settings-note">
                Share it privately with {resetLink.username}. They choose a new
                password and authenticator. Their message history returns once a
                member grants them keys. Do not share this link publicly.
              </p>
            </div>
          )}

          {membersLoading ? (
            <p className="settings-note" role="status">
              Loading members…
            </p>
          ) : membersError !== null ? (
            <p className="settings-error" role="alert">
              {membersError}
            </p>
          ) : orderedMembers.length === 0 ? (
            <p className="settings-note">No members yet.</p>
          ) : (
            <ul className="settings-member-list" aria-label="Members">
              {orderedMembers.map((member) => {
                const disabled = member.status === 'disabled';
                const isSelf = member.id === currentAccountId;
                const canManage = !disabled && !isSelf;
                return (
                  <li
                    key={member.id}
                    className={`settings-member-row${
                      disabled ? ' settings-member-row-disabled' : ''
                    }`}
                  >
                    <div className="settings-member-main">
                      <span className="settings-member-name">
                        {member.username}
                      </span>
                      {member.role === 'admin' && (
                        <span className="member-tag">admin</span>
                      )}
                      {isSelf && (
                        <span className="member-tag member-you">you</span>
                      )}
                      {disabled && (
                        <span className="member-tag settings-member-removed">
                          removed
                        </span>
                      )}
                    </div>
                    {canManage && (
                      <div className="settings-member-actions">
                        {member.role === 'member' ? (
                          <button
                            type="button"
                            className="button-secondary settings-member-action"
                            aria-label={`Promote ${member.username}`}
                            onClick={() =>
                              openMemberDialog({
                                kind: 'role',
                                member,
                                nextRole: 'admin',
                              })
                            }
                          >
                            Promote
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="button-secondary settings-member-action"
                            aria-label={`Demote ${member.username}`}
                            onClick={() =>
                              openMemberDialog({
                                kind: 'role',
                                member,
                                nextRole: 'member',
                              })
                            }
                          >
                            Demote
                          </button>
                        )}
                        <button
                          type="button"
                          className="button-secondary settings-member-action"
                          aria-label={`Reset password for ${member.username}`}
                          onClick={() =>
                            openMemberDialog({ kind: 'reset', member })
                          }
                        >
                          Reset password
                        </button>
                        <button
                          type="button"
                          className="button-secondary settings-member-action settings-member-remove"
                          aria-label={`Remove ${member.username}`}
                          onClick={() =>
                            openMemberDialog({ kind: 'remove', member })
                          }
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="settings-note">
            Removed members keep their account name. Their sessions and push
            subscriptions end immediately.
          </p>
        </section>
      )}

      {isAdmin && (
        <section
          className="settings-section"
          aria-labelledby="settings-invites-title"
        >
          <h2 id="settings-invites-title">Invites</h2>
          <p className="settings-description">
            Create a single-use invite link for a new member. The link expires
            after the duration you choose.
          </p>

          <form
            className="form settings-invite-form"
            onSubmit={(event) => void handleCreateInvite(event)}
            noValidate
          >
            <div className="settings-invite-fields">
              <TextField
                id="invite-hours"
                label="Duration (hours)"
                type="number"
                inputMode="numeric"
                min={INVITE_MIN_HOURS}
                max={INVITE_MAX_HOURS}
                step={1}
                value={inviteHours}
                onChange={(event) => setInviteHours(event.target.value)}
                hint={`Between ${INVITE_MIN_HOURS} and ${INVITE_MAX_HOURS} hours.`}
                error={inviteFieldErrors.hours}
                disabled={inviteBusy}
                required
              />
              <TextField
                id="invite-code"
                label="Authenticator code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={TOTP_DIGITS}
                value={inviteTotpCode}
                onChange={(event) =>
                  setInviteTotpCode(
                    event.target.value.replace(/\D/g, '').slice(0, TOTP_DIGITS),
                  )
                }
                hint={`A fresh ${TOTP_DIGITS}-digit code is required.`}
                error={inviteFieldErrors.code}
                disabled={inviteBusy}
                required
              />
            </div>
            {inviteError !== null && (
              <p className="settings-error" role="alert">
                {inviteError}
              </p>
            )}
            <button type="submit" disabled={inviteBusy}>
              {inviteBusy ? 'Creating invite…' : 'Create invite'}
            </button>
          </form>

          {createdInviteUrl !== null && (
            <div className="invite-created">
              <p className="settings-toggle-title">Invite link</p>
              <p className="settings-note">
                Copy this link now. It is shown once and will not be shown again.
              </p>
              <div className="invite-url-row">
                <code className="invite-url">{createdInviteUrl}</code>
                <button
                  type="button"
                  className="button-secondary invite-copy"
                  onClick={() => void handleCopyInviteUrl()}
                >
                  Copy link
                </button>
              </div>
              {inviteCopyStatus !== null && (
                <p className="settings-toggle-status" role="status">
                  {inviteCopyStatus}
                </p>
              )}
              <p className="settings-note">
                Anyone with this link can create an account until it expires or
                is revoked. Do not share it publicly.
              </p>
            </div>
          )}

          <h3 className="settings-invite-heading">Existing invites</h3>
          {invitesLoading ? (
            <p className="settings-note" role="status">
              Loading invites…
            </p>
          ) : invitesError !== null ? (
            <p className="settings-error" role="alert">
              {invitesError}
            </p>
          ) : invites.length === 0 ? (
            <p className="settings-note">No invites yet.</p>
          ) : (
            <ul className="invite-list">
              {invites.map((invite) => {
                const status = inviteStatus(invite, Date.now());
                const created = formatWhen(invite.createdAt);
                return (
                  <li className="invite-row" key={invite.id}>
                    <div className="invite-row-main">
                      <span className={`invite-status invite-status-${status}`}>
                        {INVITE_STATUS_LABEL[status]}
                      </span>
                      <span className="invite-row-time">
                        Created {created}
                      </span>
                      <span className="invite-row-time">
                        Expires {formatWhen(invite.expiresAt)}
                      </span>
                    </div>
                    {status === 'active' && (
                      <button
                        type="button"
                        className="link-button invite-revoke"
                        aria-label={`Revoke invite created ${created}`}
                        onClick={() => void handleRevokeInvite(invite)}
                        disabled={revokingInviteId !== null}
                      >
                        {revokingInviteId === invite.id ? 'Revoking…' : 'Revoke'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {revokeError !== null && (
            <p className="settings-error" role="alert">
              {revokeError}
            </p>
          )}
          <p className="settings-note">
            Invite codes are shown only once. This list never contains the code.
          </p>
        </section>
      )}

      {isAdmin && (
        <section
          className="settings-section"
          aria-labelledby="settings-audit-title"
        >
          <h2 id="settings-audit-title">Audit log</h2>
          <p className="settings-description">
            Recent admin actions, newest first. Codes, reset links, and keys are
            never shown here.
          </p>

          {auditLoading ? (
            <p className="settings-note" role="status">
              Loading audit log…
            </p>
          ) : auditError !== null ? (
            <p className="settings-error" role="alert">
              {auditError}
            </p>
          ) : auditEntries.length === 0 ? (
            <p className="settings-note">No admin actions yet.</p>
          ) : (
            <ol className="audit-list" aria-label="Audit log">
              {auditEntries.map((entry) => (
                <li className="audit-row" key={entry.id}>
                  <span className="audit-action">
                    {auditActionLabel(entry.action)}
                  </span>
                  <span className="audit-actor">{auditActor(entry.actor)}</span>
                  {entry.target !== null && entry.target !== '' && (
                    <span className="audit-target">{entry.target}</span>
                  )}
                  <time className="audit-time" dateTime={entry.createdAt}>
                    {formatWhen(entry.createdAt)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {pushPublicKey !== null && (
        <section
          className="settings-section"
          aria-labelledby="settings-notifications-title"
        >
          <h2 id="settings-notifications-title">Notifications</h2>

          {!supported ? (
            <p className="note">{UNSUPPORTED_TEXT}</p>
          ) : iosNeedsInstall ? (
            <p className="notice notice-info">{IOS_INSTALL_TEXT}</p>
          ) : (
            <>
              <div className="settings-toggle-row">
                <div className="settings-toggle-copy">
                  <p className="settings-toggle-title">Push notifications</p>
                  <p className="settings-toggle-status" role="status">
                    {pushState === 'checking'
                      ? 'Checking this device…'
                      : subscribed
                        ? 'Notifications are on for this device.'
                        : 'Notifications are off for this device.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={subscribed}
                  aria-label="Push notifications on this device"
                  className="settings-switch"
                  onClick={() => void handleToggle()}
                  disabled={toggleDisabled}
                />
              </div>
              {pushError !== null && (
                <p className="settings-error" role="alert">
                  {pushError}
                </p>
              )}
            </>
          )}

          <p className="settings-note">{PUSH_PRIVACY_NOTE}</p>
        </section>
      )}

      <section className="settings-section" aria-labelledby="settings-export-title">
        <h2 id="settings-export-title">Export</h2>
        <p className="settings-description">
          Download one JSON file with every message, channel, member, read
          marker, and cached media file stored on this device.
        </p>
        <p className="settings-note">
          The file is not encrypted. Anyone who opens it can read everything in
          it. Queued messages that have not been sent and cached keys are not
          included.
        </p>
        {exportNotice !== null && (
          <p className="notice notice-info settings-action-note" role="status">
            {exportNotice}
          </p>
        )}
        <button
          type="button"
          className="button-secondary settings-action"
          onClick={openExport}
        >
          Export this device
        </button>
      </section>

      <section
        className="settings-section settings-danger-section"
        aria-labelledby="settings-device-title"
      >
        <h2 id="settings-device-title">This device</h2>
        <p className="settings-description">
          Remove all local messages, channels, members, cached media, and cached
          keys from this browser, then sign out.
        </p>
        <p className="settings-note">
          Your account and messages stay on the server. This cannot be undone on
          this device.
        </p>
        <button
          type="button"
          className="button-danger settings-action"
          onClick={openClear}
        >
          Log out and clear this device
        </button>
      </section>

      {memberDialog !== null && (
        <Dialog
          title={memberDialogTitle(memberDialog)}
          onClose={memberBusy ? () => undefined : closeMemberDialog}
          initialFocusSelector="#member-totp-code"
          className="member-dialog"
        >
          <div className="member-dialog-body">
            {memberDialog.kind === 'role' &&
              (memberDialog.nextRole === 'admin' ? (
                <p>
                  This grants admin access. They can manage channels, invites,
                  and other members.
                </p>
              ) : (
                <p>
                  This removes admin access. They will no longer manage
                  channels, invites, or other members.
                </p>
              ))}
            {memberDialog.kind === 'reset' && (
              <>
                <p>
                  This creates a one-time link that expires after 24 hours.
                  They choose a new password and authenticator.
                </p>
                <p>
                  Their message history returns once a member grants them keys.
                  If this account may be compromised, remove it instead.
                </p>
              </>
            )}
            {memberDialog.kind === 'remove' && (
              <>
                <p>
                  They keep the messages they already have. New messages will no
                  longer be readable to them.
                </p>
                <p>
                  Their sessions and push subscriptions end immediately.
                </p>
              </>
            )}
          </div>

          <div className="form member-dialog-form">
            <TextField
              id="member-totp-code"
              label="Authenticator code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={TOTP_DIGITS}
              value={memberCode}
              onChange={(event) =>
                setMemberCode(
                  event.target.value.replace(/\D/g, '').slice(0, TOTP_DIGITS),
                )
              }
              hint={`A fresh ${TOTP_DIGITS}-digit code is required.`}
              error={memberFieldError}
              disabled={memberBusy}
              required
            />
          </div>

          {memberError !== null && (
            <p className="settings-error" role="alert">
              {memberError}
            </p>
          )}

          <div className="form-actions confirm-dialog-actions">
            <button
              type="button"
              className={
                memberDialog.kind === 'remove' ? 'button-danger' : undefined
              }
              onClick={() => void handleMemberConfirm()}
              disabled={memberBusy}
            >
              {memberBusy
                ? memberBusyLabel(memberDialog)
                : memberConfirmLabel(memberDialog)}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={closeMemberDialog}
              disabled={memberBusy}
            >
              Cancel
            </button>
          </div>
        </Dialog>
      )}

      {dialog === 'export' && (
        <ConfirmDialog
          title="Export this device?"
          confirmLabel="Download export"
          busyLabel="Preparing export…"
          busy={exportBusy}
          error={exportError}
          onConfirm={() => void handleExport()}
          onCancel={closeExport}
        >
          <p>
            This creates one JSON file with every message, channel, member, read
            marker, and cached media file stored on this device for{' '}
            <strong>{session.account.username}</strong>.
          </p>
          <p className="notice notice-error">
            The export is not encrypted. Anyone who opens the file can read
            everything in it.
          </p>
          <p className="settings-note">
            Queued messages that have not been sent and cached keys are not
            included.
          </p>
        </ConfirmDialog>
      )}

      {dialog === 'clear' && (
        <ConfirmDialog
          title="Log out and clear this device?"
          confirmLabel="Log out and clear"
          busyLabel="Clearing this device…"
          busy={clearBusy}
          error={clearError}
          danger
          onConfirm={() => void handleClearDevice()}
          onCancel={closeClear}
        >
          <p>
            This removes every message, channel, member, cached media file, and
            cached key from this browser. It cannot be undone.
          </p>
          <p className="settings-note">
            Your account and messages stay on the server. The installed app stays
            available.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
