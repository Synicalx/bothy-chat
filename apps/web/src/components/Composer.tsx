// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';
import type { EnvelopeGif, EnvelopeMedia } from '@bothy/shared/envelope';

import type { GifSearchResult } from '../gifs/klipy';
import { MediaProcessingError } from '../media/process';
import { prepareAttachment } from '../media/service';
import { GifPicker } from './GifPicker';

/**
 * The composer for one active channel.
 *
 * Sending is text, one attachment, or both. The text is passed through exactly
 * as typed: no trimming, folding, or newline stripping. The byte guard is a UX
 * bound; the server still enforces the exact ciphertext cap.
 */

/**
 * Room left for the envelope JSON, the `0x01` nonce and tag, and base64. The
 * ciphertext cap is a hard server limit, so the composer stays conservative.
 */
const MESSAGE_OVERHEAD_BYTES = 512;
const MAX_TEXT_BYTES = MAX_MESSAGE_CIPHERTEXT_BYTES - MESSAGE_OVERHEAD_BYTES;

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/**
 * True on touch-first devices. A missing or throwing `matchMedia` falls back to
 * the fine-pointer (desktop) behaviour, which is the safe default.
 */
function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    try {
      return window.matchMedia('(pointer: coarse)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    let query: MediaQueryList;
    try {
      query = window.matchMedia('(pointer: coarse)');
    } catch {
      return;
    }

    const update = (): void => {
      setCoarse(query.matches);
    };

    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update);
      return () => {
        query.removeEventListener('change', update);
      };
    }

    query.addListener(update);
    return () => {
      query.removeListener(update);
    };
  }, []);

  return coarse;
}

/** What the composer hands the outbox: the exact text and an optional file. */
export interface ComposerDraft {
  readonly text: string;
  readonly media: EnvelopeMedia | null;
}

type Attachment =
  | { readonly status: 'preparing'; readonly file: File; readonly previewUrl: string | null }
  | {
      readonly status: 'ready';
      readonly file: File;
      readonly previewUrl: string | null;
      readonly media: EnvelopeMedia;
    }
  | {
      readonly status: 'error';
      readonly file: File;
      readonly previewUrl: string | null;
      readonly message: string;
    };

/**
 * A short, user-safe explanation. It never contains a key, byte count, or
 * local path; only the category of failure.
 */
function uploadErrorMessage(error: unknown): string {
  if (error instanceof MediaProcessingError) {
    switch (error.code) {
      case 'video_too_large':
        return 'That video is too large. The limit is 10MB.';
      case 'images_too_large':
      case 'processing_failed':
        return "Couldn't process that image.";
      case 'unsupported_type':
        return "That file type isn't supported.";
    }
  }
  return "Couldn't upload that file.";
}

export interface ComposerProps {
  /** False when the device cannot send yet, for example because it is locked. */
  readonly canSend: boolean;
  /** True while the outbox is draining. Rendered quietly, never as a spinner. */
  readonly sending: boolean;
  /** A quiet line above the field, for example the unlock prompt. */
  readonly notice?: ReactNode;
  readonly onSend: (draft: ComposerDraft) => Promise<void>;
  /** Defaults to the real media service; tests inject a fake. */
  readonly prepareMedia?: (file: File) => Promise<EnvelopeMedia>;
  /** True only when the instance has a GIF provider configured. */
  readonly gifEnabled: boolean;
  /** Public client key from `/api/config`; empty when GIFs are disabled. */
  readonly gifApiKey: string;
  /** Sends a GIF immediately, without touching the text or attachment draft. */
  readonly onSendGif?: (gif: EnvelopeGif) => Promise<void>;
  /** Injectable GIF search; defaults to the real KLIPY client. */
  readonly searchGifs?: (
    query: string,
    signal?: AbortSignal,
  ) => Promise<GifSearchResult[]>;
}

export function Composer({
  canSend,
  sending,
  notice,
  onSend,
  prepareMedia = prepareAttachment,
  gifEnabled,
  gifApiKey,
  onSendGif,
  searchGifs,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);
  const prepareTokenRef = useRef(0);
  const coarse = useCoarsePointer();

  const readyMedia =
    attachment !== null && attachment.status === 'ready' ? attachment.media : null;
  const preparing = attachment !== null && attachment.status === 'preparing';
  const tooLong = byteLength(text) > MAX_TEXT_BYTES;
  const canSubmit =
    canSend &&
    !busy &&
    !preparing &&
    !tooLong &&
    (text.length > 0 || readyMedia !== null);
  const attachDisabled = !canSend || busy || preparing;

  function revokePreview(): void {
    if (previewUrlRef.current === null) {
      return;
    }
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = null;
  }

  // Cancel any in-flight prepare and release the preview URL on unmount.
  useEffect(() => {
    return () => {
      prepareTokenRef.current += 1;
      revokePreview();
    };
  }, []);

  // Grow to the content, then let the CSS max-height take over and scroll.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) {
      return;
    }
    textarea.style.height = 'auto';
    if (textarea.scrollHeight > 0) {
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  }, [text]);

  /** Replace any previous preview with one for this file, when it is an image. */
  function createPreview(file: File): string | null {
    revokePreview();
    if (!file.type.startsWith('image/')) {
      return null;
    }
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return null;
    }
    const url = URL.createObjectURL(file);
    previewUrlRef.current = url;
    return url;
  }

  async function runPrepare(file: File, previewUrl: string | null): Promise<void> {
    const token = prepareTokenRef.current + 1;
    prepareTokenRef.current = token;
    setError(null);
    setAttachment({ status: 'preparing', file, previewUrl });

    try {
      const media = await prepareMedia(file);
      if (prepareTokenRef.current !== token) {
        return;
      }
      setAttachment({ status: 'ready', file, previewUrl, media });
    } catch (uploadError) {
      if (prepareTokenRef.current !== token) {
        return;
      }
      setAttachment({
        status: 'error',
        file,
        previewUrl,
        message: uploadErrorMessage(uploadError),
      });
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0] ?? null;
    // Allow selecting the same file again after a remove.
    event.target.value = '';
    if (file === null) {
      return;
    }
    const previewUrl = createPreview(file);
    void runPrepare(file, previewUrl);
  }

  function retryAttachment(): void {
    if (attachment === null) {
      return;
    }
    void runPrepare(attachment.file, attachment.previewUrl);
  }

  function removeAttachment(): void {
    // Any pending prepare must not write back after the attachment is gone.
    prepareTokenRef.current += 1;
    revokePreview();
    setAttachment(null);
    if (fileInputRef.current !== null) {
      fileInputRef.current.value = '';
    }
  }

  async function submit(): Promise<void> {
    if (!canSubmit) {
      return;
    }

    setError(null);
    setBusy(true);
    try {
      await onSend({ text, media: readyMedia });
      setText('');
      removeAttachment();
      textareaRef.current?.focus();
    } catch {
      // Keep the typed text and attachment so a local storage failure never
      // loses a message.
      setError("Couldn't queue that message. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey || coarse) {
      return;
    }
    // Never send while an IME composition is open.
    if (event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    void submit();
  }

  return (
    <div className="composer">
      {notice !== undefined && notice !== null && (
        <p className="composer-notice">{notice}</p>
      )}

      {error !== null && (
        <p className="composer-error" role="alert">
          {error}
        </p>
      )}

      {attachment !== null && (
        <div className="composer-attachment">
          {attachment.previewUrl !== null && (
            <img
              className="composer-attachment-preview"
              alt="Attachment preview"
              src={attachment.previewUrl}
            />
          )}

          {attachment.status === 'preparing' && (
            <p className="composer-note" role="status">
              Uploading…
            </p>
          )}

          {attachment.status === 'error' && (
            <>
              <p className="composer-error" role="alert">
                {attachment.message}
              </p>
              <div className="composer-attachment-actions">
                <button
                  type="button"
                  className="button-secondary"
                  onClick={retryAttachment}
                  disabled={busy}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={removeAttachment}
                  disabled={busy}
                >
                  Remove
                </button>
              </div>
            </>
          )}

          {attachment.status === 'ready' && (
            <div className="composer-attachment-actions">
              <button
                type="button"
                className="button-secondary"
                onClick={removeAttachment}
                disabled={busy}
              >
                Remove
              </button>
            </div>
          )}
        </div>
      )}

      <div className="composer-row">
        <input
          ref={fileInputRef}
          className="visually-hidden"
          type="file"
          accept="image/*,video/*"
          aria-label="Choose media file"
          tabIndex={-1}
          hidden
          onChange={handleFileChange}
        />
        <button
          type="button"
          className={coarse ? 'composer-attach composer-attach-icon' : 'composer-attach'}
          aria-label="Attach media"
          onClick={() => fileInputRef.current?.click()}
          disabled={attachDisabled}
        >
          {coarse ? '+' : 'Attach'}
        </button>
        {gifEnabled && gifApiKey.trim().length > 0 && onSendGif !== undefined && (
          <button
            type="button"
            className="composer-gif"
            aria-label="Open GIF picker"
            aria-haspopup="dialog"
            aria-expanded={gifPickerOpen}
            onClick={() => setGifPickerOpen(true)}
            disabled={!canSend || busy}
          >
            GIF
          </button>
        )}
        <textarea
          ref={textareaRef}
          className="composer-input"
          aria-label="Message"
          placeholder="Write a message"
          rows={1}
          value={text}
          disabled={!canSend}
          onChange={(event) => {
            setText(event.target.value);
            if (error !== null) {
              setError(null);
            }
          }}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          className="composer-send"
          onClick={() => void submit()}
          disabled={!canSubmit}
          aria-busy={sending || busy ? true : undefined}
        >
          Send
        </button>
      </div>

      {tooLong && (
        <p className="composer-note composer-too-long">Message is too long.</p>
      )}

      {gifPickerOpen &&
        gifEnabled &&
        gifApiKey.trim().length > 0 &&
        onSendGif !== undefined && (
          <GifPicker
            apiKey={gifApiKey}
            search={searchGifs}
            onSelect={onSendGif}
            onClose={() => setGifPickerOpen(false)}
          />
        )}
    </div>
  );
}
