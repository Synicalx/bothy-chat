import { useEffect, useState } from 'react';
import type { PublicConfig } from '@bothy/shared';
import { fetchPublicConfig } from './api/config';
import { SeedPreview } from './seed-preview/SeedPreview';

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly config: PublicConfig }
  | { readonly status: 'error' };

function LoadingState() {
  return (
    <section className="card" role="status" aria-live="polite">
      <p className="loading-text">Loading server configuration…</p>
    </section>
  );
}

function ReadyState({ config }: { readonly config: PublicConfig }) {
  return (
    <section className="card" aria-labelledby="server-name">
      <p className="product">Bothy</p>
      <h1 id="server-name">{config.serverName}</h1>
      <p className="badge">M1 database</p>
      <p className="lead">
        The {config.serverName} instance is running the Bothy M1 database
        milestone. The API still serves only health and config.
      </p>
      <p className="note">
        Accounts, channels, messaging, and encryption arrive in later milestones.
      </p>
    </section>
  );
}

function ErrorState({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <section className="card" role="alert">
      <h1>Unable to load configuration</h1>
      <p className="lead">
        The server did not return a usable configuration. Check your connection
        and try again.
      </p>
      <button type="button" onClick={onRetry}>
        Try again
      </button>
    </section>
  );
}

export function App() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setState({ status: 'loading' });

    fetchPublicConfig(controller.signal)
      .then((config) => {
        if (active) {
          setState({ status: 'ready', config });
        }
      })
      .catch(() => {
        if (active) {
          setState({ status: 'error' });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt]);

  function retry() {
    setState({ status: 'loading' });
    setAttempt((current) => current + 1);
  }

  return (
    <main className="shell">
      {state.status === 'loading' && <LoadingState />}
      {state.status === 'ready' && (
        <>
          <ReadyState config={state.config} />
          {import.meta.env.DEV && <SeedPreview />}
        </>
      )}
      {state.status === 'error' && <ErrorState onRetry={retry} />}
    </main>
  );
}
