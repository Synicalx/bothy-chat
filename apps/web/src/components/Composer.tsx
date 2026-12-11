import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

/**
 * The composer for one active channel.
 *
 * Sending is text only. The plaintext is passed through exactly as typed: no
 * trimming, folding, or newline stripping. The byte guard is a UX bound; the
 * server still enforces the exact ciphertext cap.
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

export interface ComposerProps {
  /** False when the device cannot send yet, for example because it is locked. */
  readonly canSend: boolean;
  /** True while the outbox is draining. Rendered quietly, never as a spinner. */
  readonly sending: boolean;
  /** A quiet line above the field, for example the unlock prompt. */
  readonly notice?: ReactNode;
  readonly onSend: (text: string) => Promise<void>;
}

export function Composer({ canSend, sending, notice, onSend }: ComposerProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const coarse = useCoarsePointer();

  const tooLong = byteLength(text) > MAX_TEXT_BYTES;
  const canSubmit = canSend && !busy && text.length > 0 && !tooLong;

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

  async function submit(): Promise<void> {
    if (!canSubmit) {
      return;
    }

    setError(null);
    setBusy(true);
    try {
      await onSend(text);
      setText('');
      textareaRef.current?.focus();
    } catch {
      // Keep the typed text so a local storage failure never loses a message.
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

      <div className="composer-row">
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
    </div>
  );
}
