import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type {
  CreateChannelRequest,
  PatchChannelRequest,
  PublicConfig,
} from '@bothy/shared';
import { POLL_INTERVAL_HIDDEN_MS } from '@bothy/shared/config';

import * as endpointsApi from '../api/endpoints';
import {
  createChannel,
  patchChannel,
  type PublicAccount,
} from '../api/endpoints';
import { ApiClientError } from '../api/transport';
import { ChannelDialog } from '../components/ChannelDialog';
import { ChannelSidebar } from '../components/ChannelSidebar';
import { ChannelView } from '../components/ChannelView';
import { Drawer, MenuButton } from '../components/Drawer';
import { sortChannelsForSidebar } from '../components/ChannelList';
import { setCachedAccountId } from '../db/key-store';
import type {
  StoredChannel,
  StoredMember,
  StoredMessage,
} from '../db/idb';
import { bootstrapFirstKey } from '../keys/bootstrap';
import { KeyServiceError, type KeyService } from '../keys/service';
import type { KeyStatus } from '../keys/types';
import {
  getLastChannelId,
  getMessagesForChannel,
  markChannelRead,
  setLastChannelId,
} from '../messages/store';
import { navigate, useRoute } from '../router';
import { useApp, type SessionState } from '../state/app';
import { useSyncService } from '../sync/useSync';
import {
  SyncService,
  type SyncError,
  type SyncState,
} from '../sync/service';

type Phase = 'checking' | 'ready' | 'error' | 'redirecting';

const EMPTY_MEMBERS: readonly StoredMember[] = [];
const EMPTY_UNREAD: ReadonlyMap<number, number> = new Map();

function isUnauthorized(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'unauthorized'
  );
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.kind === 'api' &&
    error.code === 'conflict'
  );
}

function parseChannelId(value: string | undefined): number | null {
  if (value === undefined || !/^\d+$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * The session landing and channel shell.
 *
 * The outer component keeps the M3 key onboarding exactly as it was: hydrate
 * the cached bundle, bootstrap the first key for an admin, route to unlock or
 * waiting when there is nothing to read, and keep the maintenance loop running
 * so grants and rotations finish. It never shows a key version or per-device
 * key state. The inner shell, mounted only once keys are ready, owns the single
 * `SyncService`.
 */
export function ChatScreen() {
  const {
    config,
    session,
    setSession,
    keyMaterial,
    keyStatus,
    setKeyStatus,
    keyService,
    logout,
  } = useApp();

  const [phase, setPhase] = useState<Phase>(
    keyStatus?.hasKeys === true ? 'ready' : 'checking',
  );
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session === null) {
      return;
    }

    const account = session.account;
    let active = true;
    let timer: ReturnType<typeof setInterval> | undefined;

    function routeFor(status: KeyStatus): void {
      if (status.hasKeys) {
        return;
      }
      setPhase('redirecting');
      navigate(status.needsUnlock ? '/unlock' : '/waiting', { replace: true });
    }

    function fail(error: unknown): void {
      if (!active) {
        return;
      }
      if (isUnauthorized(error)) {
        setSession(null);
        navigate('/login');
        return;
      }
      setPhase('error');
    }

    async function maintain(): Promise<void> {
      try {
        const status = await keyService.maintain(keyMaterial.privateKeyBundle);
        if (!active) {
          return;
        }
        setKeyStatus(status);
        routeFor(status);
      } catch (error) {
        if (!active) {
          return;
        }
        if (error instanceof KeyServiceError && error.code === 'aborted') {
          return;
        }
        if (isUnauthorized(error)) {
          setSession(null);
          navigate('/login');
        }
        // Transient failures keep the shell in place; the next pass retries.
      }
    }

    async function start(): Promise<void> {
      let status: KeyStatus;

      if (keyStatus === null) {
        setPhase('checking');

        try {
          await setCachedAccountId(account.id);
          status = await keyService.hydrate(keyMaterial.privateKeyBundle);

          if (status.serverKeyVersion === 0 && account.role === 'admin') {
            try {
              await bootstrapFirstKey(
                account.id,
                account.role,
                status.serverKeyVersion,
              );
            } catch (error) {
              if (!isConflict(error)) {
                throw error;
              }
              // Another client (or a duplicate effect) claimed version 1.
            }
            status = await keyService.hydrate(keyMaterial.privateKeyBundle);
          }
        } catch (error) {
          fail(error);
          return;
        }

        if (!active) {
          return;
        }
        setKeyStatus(status);
      } else {
        status = keyStatus;
      }

      if (!status.hasKeys) {
        routeFor(status);
        return;
      }

      setPhase('ready');

      // One pass on mount, then the maintenance interval. Every open client
      // with a key runs this, so grants and rotations finish without prompting.
      await maintain();
      if (!active) {
        return;
      }
      timer = setInterval(() => {
        void maintain();
      }, POLL_INTERVAL_HIDDEN_MS);
    }

    void start();

    return () => {
      active = false;
      if (timer !== undefined) {
        clearInterval(timer);
      }
    };
    // The loop is intentionally bound to the mount (and to an explicit retry).
  }, [attempt]);

  const handleLogout = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      await logout();
    } finally {
      setBusy(false);
    }
  }, [logout]);

  if (session === null) {
    return null;
  }

  if (phase === 'ready') {
    return (
      <SyncShell
        config={config}
        account={session.account}
        keyService={keyService}
        setSession={setSession}
        logout={handleLogout}
      />
    );
  }

  return (
    <section className="card chat-shell" aria-labelledby="chat-status-title">
      <header className="chat-shell-header">
        <p className="product">{config.serverName}</p>
        <h1 id="chat-status-title">Opening…</h1>
      </header>

      {phase === 'error' && (
        <div className="chat-shell-status">
          <p className="notice notice-error" role="alert">
            We couldn't finish opening. Check your connection and try again.
          </p>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setPhase('checking');
              setAttempt((current) => current + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}

      {phase === 'checking' && (
        <p className="note" role="status">
          Opening…
        </p>
      )}

      {phase === 'redirecting' && <p className="loading-text">Redirecting…</p>}

      <div className="chat-shell-actions">
        <button
          type="button"
          className="button-secondary"
          onClick={() => void handleLogout()}
          disabled={busy}
        >
          {busy ? 'Logging out…' : 'Log out'}
        </button>
      </div>
    </section>
  );
}

interface SyncShellProps {
  readonly config: PublicConfig;
  readonly account: PublicAccount;
  readonly keyService: KeyService;
  readonly setSession: (session: SessionState | null) => void;
  readonly logout: () => Promise<void>;
}

/**
 * Mounted only after the device holds a key. This is the one owner of the
 * `SyncService`: the service starts here and stops when this component unmounts.
 */
function SyncShell({
  config,
  account,
  keyService,
  setSession,
  logout,
}: SyncShellProps) {
  const service = useMemo(
    () => new SyncService(endpointsApi, keyService),
    [keyService],
  );
  const sync = useSyncService(service);
  const [logoutBusy, setLogoutBusy] = useState(false);

  useEffect(() => {
    if (sync?.error === 'unauthorized') {
      setSession(null);
      navigate('/login');
    }
  }, [sync?.error, setSession]);

  const handleLogout = useCallback(async (): Promise<void> => {
    setLogoutBusy(true);
    try {
      await logout();
    } finally {
      setLogoutBusy(false);
    }
  }, [logout]);

  return (
    <ChannelShell
      config={config}
      account={account}
      sync={sync}
      controller={service}
      onLogout={handleLogout}
      logoutBusy={logoutBusy}
    />
  );
}

/** The two sync operations the channel UI drives. */
export interface ChannelController {
  syncOnce(): Promise<unknown>;
  refreshUnread(): Promise<unknown>;
}

export interface ChannelShellProps {
  readonly config: PublicConfig;
  readonly account: PublicAccount;
  readonly sync: SyncState | null;
  readonly controller: ChannelController | null;
  readonly onLogout: () => void | Promise<void>;
  readonly logoutBusy: boolean;
}

type DialogState =
  | { readonly mode: 'create' }
  | { readonly mode: 'edit'; readonly channel: StoredChannel };

/**
 * The channel shell: desktop sidebar plus the selected channel, or the mobile
 * single column with a drawer. Routing lives here so switching channels is a
 * history push and never a reload.
 */
export function ChannelShell({
  config,
  account,
  sync,
  controller,
  onLogout,
  logoutBusy,
}: ChannelShellProps) {
  const route = useRoute();
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [messageState, setMessageState] = useState<{
    readonly channelId: number;
    readonly rows: readonly StoredMessage[];
  } | null>(null);

  const channels = useMemo(
    () => sortChannelsForSidebar(sync?.channels ?? []),
    [sync?.channels],
  );
  const members = sync?.members ?? EMPTY_MEMBERS;
  const unread = sync?.unread ?? EMPTY_UNREAD;

  const channelKey = channels.map((channel) => channel.id).join(',');

  const routeChannelId =
    route.path === '/channels/:id' ? parseChannelId(route.params.id) : null;
  const selected =
    routeChannelId === null
      ? undefined
      : channels.find((channel) => channel.id === routeChannelId);
  const selectedId = selected?.id ?? null;
  const messages =
    selectedId !== null && messageState?.channelId === selectedId
      ? messageState.rows
      : [];

  const loaded =
    sync !== null &&
    (sync.caughtUp ||
      sync.error !== null ||
      sync.channels.length > 0 ||
      sync.lastSeq > 0);

  const senderNames = useMemo(
    () => new Map(members.map((member) => [member.id, member.username])),
    [members],
  );

  // `/chat` is the landing: the last channel if it still exists, otherwise the
  // first active one, otherwise the first archived one.
  useEffect(() => {
    if (!loaded || route.path !== '/chat' || channels.length === 0) {
      return;
    }

    let active = true;

    async function choose(): Promise<void> {
      let last: number | null = null;
      try {
        last = await getLastChannelId();
      } catch {
        last = null;
      }
      if (!active) {
        return;
      }

      const target =
        channels.find((channel) => channel.id === last) ??
        channels[0];
      if (target !== undefined) {
        navigate(`/channels/${target.id}`, { replace: true });
      }
    }

    void choose();

    return () => {
      active = false;
    };
  }, [loaded, route.path, channelKey]);

  // An unknown or malformed channel id goes back to the landing route.
  useEffect(() => {
    if (!loaded || route.path !== '/channels/:id') {
      return;
    }
    if (selected !== undefined) {
      return;
    }
    navigate('/chat', { replace: true });
  }, [loaded, route.path, routeChannelId, selected, channelKey]);

  // Opening or switching a channel remembers it for the next `/chat` visit.
  useEffect(() => {
    if (selectedId === null) {
      return;
    }
    void setLastChannelId(selectedId).catch(() => {
      // Remembering the last channel is a convenience; a local write failure
      // must not stop the channel from rendering.
    });
  }, [selectedId]);

  // Re-read history when the channel or the sync cursor changes, then mark the
  // rows just shown as read so an open channel never carries a badge.
  useEffect(() => {
    if (selectedId === null) {
      setMessageState(null);
      return;
    }

    let active = true;

    void getMessagesForChannel(selectedId)
      .then(async (rows) => {
        if (!active) {
          return;
        }
        setMessageState({ channelId: selectedId, rows });

        try {
          await markChannelRead(selectedId);
        } catch {
          return;
        }
        if (!active) {
          return;
        }
        try {
          await controller?.refreshUnread();
        } catch {
          // A local refresh failure leaves the previous counts in place.
        }
      })
      .catch(() => {
        if (active) {
          setMessageState({ channelId: selectedId, rows: [] });
        }
      });

    return () => {
      active = false;
    };
  }, [selectedId, sync?.lastSeq, controller]);

  // A navigation from the drawer closes the drawer.
  useEffect(() => {
    setDrawerOpen(false);
  }, [routeChannelId]);

  const handleCreate = useCallback(
    async (input: CreateChannelRequest): Promise<void> => {
      await createChannel(input);
      await controller?.syncOnce();
    },
    [controller],
  );

  const handleEdit = useCallback(
    async (channel: StoredChannel, input: PatchChannelRequest): Promise<void> => {
      await patchChannel(channel.id, input);
      await controller?.syncOnce();
    },
    [controller],
  );

  const openCreateDialog = useCallback(() => {
    setDialog({ mode: 'create' });
  }, []);

  const openEditDialog = useCallback((channel: StoredChannel) => {
    setDialog({ mode: 'edit', channel });
    setDrawerOpen(false);
  }, []);

  const isAdmin = account.role === 'admin';
  const error: SyncError = sync?.error ?? null;

  const sidebar = (onSelectChannel?: () => void) => (
    <ChannelSidebar
      serverName={config.serverName}
      channels={channels}
      unread={unread}
      selectedId={selectedId}
      members={members}
      currentAccountId={account.id}
      username={account.username}
      isAdmin={isAdmin}
      onSelectChannel={onSelectChannel}
      onCreateChannel={openCreateDialog}
      onEditChannel={openEditDialog}
      onLogout={() => void onLogout()}
      logoutBusy={logoutBusy}
    />
  );

  return (
    <div className={`chat-layout${drawerOpen ? ' chat-layout-drawer-open' : ''}`}>
      <aside className="chat-sidebar" aria-label="Server">
        {sidebar()}
      </aside>

      <div className="chat-main">
        {selected !== undefined ? (
          <ChannelView
            channel={selected}
            messages={messages}
            senderNames={senderNames}
            currentAccountId={account.id}
            syncing={sync?.syncing ?? false}
            caughtUp={sync?.caughtUp ?? false}
            error={error}
            drawerOpen={drawerOpen}
            onOpenDrawer={() => setDrawerOpen(true)}
            menuButtonRef={menuButtonRef}
          />
        ) : channels.length === 0 && loaded ? (
          <ChannelPlaceholder
            title="Channels"
            drawerOpen={drawerOpen}
            onOpenDrawer={() => setDrawerOpen(true)}
            menuButtonRef={menuButtonRef}
          >
            <div className="empty-state">
              <p>No channels yet.</p>
              {isAdmin ? (
                <button type="button" onClick={openCreateDialog}>
                  Create the first channel
                </button>
              ) : (
                <p className="note">Ask an admin to create a channel.</p>
              )}
            </div>
          </ChannelPlaceholder>
        ) : (
          <ChannelPlaceholder
            title="Channels"
            drawerOpen={drawerOpen}
            onOpenDrawer={() => setDrawerOpen(true)}
            menuButtonRef={menuButtonRef}
          >
            <p className="sync-progress" role="status">
              {sync?.syncing === true ? 'Catching up…' : 'Opening…'}
            </p>
          </ChannelPlaceholder>
        )}
      </div>

      {drawerOpen && (
        <Drawer
          title="Menu"
          onClose={() => setDrawerOpen(false)}
          returnFocusRef={menuButtonRef}
        >
          {sidebar(() => setDrawerOpen(false))}
        </Drawer>
      )}

      {dialog?.mode === 'create' && (
        <ChannelDialog
          mode="create"
          onClose={() => setDialog(null)}
          onSubmit={handleCreate}
        />
      )}

      {dialog?.mode === 'edit' && (
        <ChannelDialog
          mode="edit"
          channel={dialog.channel}
          onClose={() => setDialog(null)}
          onSubmit={(input) => handleEdit(dialog.channel, input)}
        />
      )}
    </div>
  );
}

interface ChannelPlaceholderProps {
  readonly title: string;
  readonly menuButtonRef: RefObject<HTMLButtonElement | null>;
  readonly drawerOpen: boolean;
  readonly onOpenDrawer: () => void;
  readonly children: ReactNode;
}

/** The main column when no channel is selected yet. */
function ChannelPlaceholder({
  title,
  menuButtonRef,
  drawerOpen,
  onOpenDrawer,
  children,
}: ChannelPlaceholderProps) {
  return (
    <section className="channel-view" aria-labelledby="channel-placeholder-title">
      <header className="channel-header">
        <MenuButton
          buttonRef={menuButtonRef}
          expanded={drawerOpen}
          onClick={onOpenDrawer}
        />
        <div className="channel-heading">
          <h1 id="channel-placeholder-title">{title}</h1>
        </div>
      </header>
      {children}
    </section>
  );
}
