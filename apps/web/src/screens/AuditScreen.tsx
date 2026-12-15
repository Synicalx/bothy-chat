// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AUDIT_ENTRIES_MAX,
  AUDIT_SEARCH_DEBOUNCE_MS,
  AUDIT_SEARCH_MAX_LENGTH,
} from '@bothy/shared/config';

import { getAudit } from '../api/endpoints';
import type { AuditEntry } from '../api/endpoints';
import { AuditList } from '../components/AuditList';
import { AppLink } from '../components/AppLink';
import { useApp } from '../state/app';

const AUDIT_LOAD_ERROR_TEXT = 'Could not load the audit log. Try again.';

/**
 * Admin-only audit trail. Search runs on the server over every retained row,
 * not only the rows already loaded here. Entries never include codes, reset
 * links, tokens, keys, or IP addresses.
 */
export function AuditScreen() {
  const { config, session } = useApp();
  const isAdmin = session?.account.role === 'admin';

  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [entries, setEntries] = useState<readonly AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const requestToken = useRef(0);
  const lastRequested = useRef<string | null>(null);

  const load = useCallback(async (search: string): Promise<void> => {
    lastRequested.current = search;
    requestToken.current += 1;
    const token = requestToken.current;
    setLoading(true);

    try {
      const result = await getAudit(AUDIT_ENTRIES_MAX, search);
      if (token !== requestToken.current) {
        return;
      }
      setEntries(result.entries);
      setError(null);
      setLoading(false);
    } catch {
      if (token !== requestToken.current) {
        return;
      }
      setError(AUDIT_LOAD_ERROR_TEXT);
      setLoading(false);
    }
  }, []);

  // An applied query loads immediately. Form submit pre-fills it, so the
  // effect does not fetch the same query twice.
  useEffect(() => {
    if (!isAdmin) {
      return undefined;
    }
    if (lastRequested.current !== appliedQuery) {
      void load(appliedQuery);
    }
    return undefined;
  }, [appliedQuery, isAdmin, load]);

  // Typing is debounced, so a search runs after the member stops typing.
  useEffect(() => {
    if (!isAdmin) {
      return undefined;
    }
    const trimmed = query.trim();
    if (trimmed === appliedQuery) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setAppliedQuery(trimmed);
    }, AUDIT_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [appliedQuery, isAdmin, query]);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>): void => {
      event.preventDefault();
      const trimmed = query.trim();
      setAppliedQuery(trimmed);
      void load(trimmed);
    },
    [load, query],
  );

  const handleRefresh = useCallback((): void => {
    void load(appliedQuery);
  }, [appliedQuery, load]);

  if (!isAdmin) {
    return null;
  }

  const showEmpty = !loading && error === null && entries.length === 0;

  return (
    <section
      className="card settings-card audit-card"
      aria-labelledby="audit-title"
    >
      <header className="settings-header">
        <AppLink href="/settings" className="settings-back">
          ← Back to settings
        </AppLink>
        <p className="product">{config.serverName}</p>
        <h1 id="audit-title">Audit log</h1>
      </header>

      <p className="settings-description">
        Admin actions, newest first. Codes, reset links, keys, and IP addresses
        are never shown here.
      </p>

      <form
        className="audit-search"
        role="search"
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="field audit-search-field">
          <label htmlFor="audit-search">Search audit log</label>
          <input
            id="audit-search"
            type="search"
            placeholder="Admin, action, or target"
            maxLength={AUDIT_SEARCH_MAX_LENGTH}
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="audit-search-actions">
          <button type="submit">Search</button>
          <button
            type="button"
            className="button-secondary"
            onClick={handleRefresh}
            disabled={loading}
          >
            Refresh
          </button>
        </div>
      </form>

      <p className="settings-note audit-limit-note">
        Up to {AUDIT_ENTRIES_MAX} newest matching entries are shown.
      </p>

      {loading ? (
        <p className="settings-note" role="status">
          Loading audit log…
        </p>
      ) : error !== null ? (
        <div className="audit-error">
          <p className="settings-error" role="alert">
            {error}
          </p>
          <button
            type="button"
            className="button-secondary"
            onClick={handleRefresh}
          >
            Try again
          </button>
        </div>
      ) : showEmpty ? (
        <p className="settings-note">
          {appliedQuery === ''
            ? 'No admin actions yet.'
            : 'No audit entries match that search.'}
        </p>
      ) : (
        <AuditList entries={entries} />
      )}
    </section>
  );
}
