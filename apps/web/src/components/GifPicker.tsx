// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useId, useRef, useState } from 'react';
import {
  GIF_ATTRIBUTION,
  GIF_PROVIDER,
  GIF_SEARCH_DEBOUNCE_MS,
  GIF_SEARCH_PLACEHOLDER,
  MAX_GIF_QUERY_LENGTH,
} from '@bothy/shared/config';
import type { EnvelopeGif } from '@bothy/shared/envelope';

import {
  GifSearchError,
  searchGifs,
  type GifSearchResult,
} from '../gifs/klipy';
import { useDialogFocus } from './Drawer';

/**
 * The client-direct GIF picker.
 *
 * The browser searches KLIPY directly; nothing is proxied or stored. A chosen
 * GIF becomes metadata-only in an otherwise normal encrypted envelope, so it
 * sends immediately and never mixes with the text or attachment draft.
 */

export interface GifPickerProps {
  readonly apiKey: string;
  readonly onSelect: (gif: EnvelopeGif) => void | Promise<void>;
  readonly onClose: () => void;
  /** Defaults to the real KLIPY client; tests inject a fake. */
  readonly search?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<GifSearchResult[]>;
}

type ResultsState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly results: readonly GifSearchResult[] }
  | { readonly status: 'error'; readonly message: string };

function searchErrorMessage(error: unknown): string {
  if (error instanceof GifSearchError) {
    switch (error.code) {
      case 'network':
        return "Couldn't reach KLIPY. Check your connection and try again.";
      case 'timeout':
        return 'KLIPY took too long to respond. Try again.';
      case 'rate_limited':
        return 'Too many GIF searches. Wait a moment and try again.';
      case 'invalid_response':
        return "KLIPY returned something we couldn't read. Try again.";
    }
  }
  return "Couldn't load GIFs. Try again.";
}

function toEnvelopeGif(result: GifSearchResult): EnvelopeGif {
  return {
    provider: GIF_PROVIDER,
    id: result.id,
    url: result.url,
    previewUrl: result.previewUrl,
    width: result.width,
    height: result.height,
    ...(result.title === undefined ? {} : { title: result.title }),
  };
}

export function GifPicker({
  apiKey,
  onSelect,
  onClose,
  search,
}: GifPickerProps) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [state, setState] = useState<ResultsState>({ status: 'loading' });
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchId = useId();

  const runSearchRef = useRef<
    (value: string, signal: AbortSignal) => Promise<GifSearchResult[]>
  >((value, signal) => searchGifs({ apiKey, query: value, signal }));

  useEffect(() => {
    runSearchRef.current =
      search ??
      ((value, signal) => searchGifs({ apiKey, query: value, signal }));
  }, [search, apiKey]);

  useDialogFocus({
    containerRef: panelRef,
    onClose,
    initialFocusRef: searchRef,
  });

  // Coalesce keystrokes; the initial empty query loads trending immediately.
  useEffect(() => {
    if (query === debounced) {
      return;
    }
    const timer = setTimeout(() => {
      setDebounced(query);
    }, GIF_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [query, debounced]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState({ status: 'loading' });

    void runSearchRef
      .current(debounced, controller.signal)
      .then((results) => {
        if (active) {
          setState({ status: 'ready', results });
        }
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setState({ status: 'error', message: searchErrorMessage(error) });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [debounced]);

  async function handleSelect(result: GifSearchResult): Promise<void> {
    if (sendingId !== null) {
      return;
    }
    setSendError(null);
    setSendingId(result.id);

    try {
      await onSelect(toEnvelopeGif(result));
      setSendingId(null);
      onClose();
    } catch {
      setSendingId(null);
      setSendError("Couldn't send that GIF. Try again.");
    }
  }

  return (
    <div className="dialog-layer dialog-layer-dialog gif-picker-layer">
      <div className="dialog-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        className="dialog-panel gif-picker-panel"
        role="dialog"
        aria-modal="true"
        aria-label="GIF picker"
        tabIndex={-1}
      >
        <div className="dialog-header gif-picker-header">
          <h2 className="dialog-title">GIFs</h2>
          <button
            type="button"
            className="button-secondary dialog-close"
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <label className="visually-hidden" htmlFor={searchId}>
          Search GIFs
        </label>
        <input
          ref={searchRef}
          id={searchId}
          className="gif-picker-search"
          type="search"
          placeholder={GIF_SEARCH_PLACEHOLDER}
          maxLength={MAX_GIF_QUERY_LENGTH}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />

        {state.status === 'loading' && (
          <p className="gif-picker-status" role="status">
            Loading GIFs…
          </p>
        )}

        {state.status === 'error' && (
          <p className="gif-picker-status gif-picker-error" role="alert">
            {state.message}
          </p>
        )}

        {state.status === 'ready' && state.results.length === 0 && (
          <p className="gif-picker-status">No GIFs found.</p>
        )}

        {state.status === 'ready' && state.results.length > 0 && (
          <ul className="gif-picker-grid">
            {state.results.map((result) => (
              <li key={result.id} className="gif-picker-cell">
                <button
                  type="button"
                  className="gif-picker-button"
                  aria-label={result.title ?? 'GIF'}
                  aria-busy={sendingId === result.id ? true : undefined}
                  disabled={sendingId !== null}
                  onClick={() => void handleSelect(result)}
                >
                  <img
                    className="gif-picker-image"
                    src={result.previewUrl}
                    alt={result.title ?? 'GIF'}
                    width={result.width}
                    height={result.height}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}

        {sendingId !== null && (
          <p className="gif-picker-status" role="status">
            Sending GIF…
          </p>
        )}

        {sendError !== null && (
          <p className="gif-picker-status gif-picker-error" role="alert">
            {sendError}
          </p>
        )}

        <p className="gif-picker-attribution">{GIF_ATTRIBUTION}</p>
        <p className="gif-picker-note">
          GIFs load directly from KLIPY and are not end-to-end encrypted.
        </p>
      </div>
    </div>
  );
}
