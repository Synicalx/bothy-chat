// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  useEffect,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusableIn(container: HTMLElement | null): HTMLElement[] {
  if (container === null) {
    return [];
  }
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute('aria-hidden') !== 'true',
  );
}

interface FocusOptions {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  /** A selector for the first element to focus, used when no ref is supplied. */
  readonly initialFocusSelector?: string;
}

/**
 * Dialog focus management shared by the mobile drawer and the channel form.
 * Focus moves into the panel on mount, Tab cycles inside it, Escape closes it,
 * and focus returns to the opener when the panel unmounts.
 */
export function useDialogFocus({
  containerRef,
  onClose,
  returnFocusRef,
  initialFocusRef,
  initialFocusSelector,
}: FocusOptions): void {
  useEffect(() => {
    const panel = containerRef.current;
    const previous = document.activeElement;
    const selected =
      initialFocusSelector === undefined || panel === null
        ? null
        : panel.querySelector<HTMLElement>(initialFocusSelector);
    const target =
      initialFocusRef?.current ??
      selected ??
      focusableIn(panel)[0] ??
      panel;

    target?.focus();

    return () => {
      const returnTo =
        returnFocusRef?.current ??
        (previous instanceof HTMLElement ? previous : null);
      returnTo?.focus();
    };
    // Mount-only: the opener and initial target are fixed for one open cycle.
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'Tab') {
        return;
      }

      const panel = containerRef.current;
      if (panel === null) {
        return;
      }

      const focusable = focusableIn(panel);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;

      if (event.shiftKey && (current === first || current === panel)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first?.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [containerRef, onClose]);
}

interface DialogProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly variant?: 'dialog' | 'drawer';
  readonly hideTitle?: boolean;
  readonly closeLabel?: string;
  readonly panelId?: string;
  readonly className?: string;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  readonly initialFocusSelector?: string;
}

/**
 * A modal surface: backdrop, labelled panel, Escape handling, and a focus trap.
 * The drawer is the same surface with a side-panel variant.
 */
export function Dialog({
  title,
  onClose,
  children,
  variant = 'dialog',
  hideTitle = false,
  closeLabel = 'Close',
  panelId,
  className,
  returnFocusRef,
  initialFocusRef,
  initialFocusSelector,
}: DialogProps) {
  const generatedId = useId();
  const titleId = `${generatedId}-title`;
  const panelRef = useRef<HTMLDivElement>(null);

  useDialogFocus({
    containerRef: panelRef,
    onClose,
    returnFocusRef,
    initialFocusRef,
    initialFocusSelector,
  });

  return (
    <div className={`dialog-layer dialog-layer-${variant}`}>
      <div className="dialog-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        id={panelId}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`dialog-panel${className === undefined ? '' : ` ${className}`}`}
        tabIndex={-1}
      >
        <div className="dialog-header">
          <h2 id={titleId} className={hideTitle ? 'visually-hidden' : 'dialog-title'}>
            {title}
          </h2>
          <button
            type="button"
            className="button-secondary dialog-close"
            onClick={onClose}
            aria-label={closeLabel}
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface DrawerProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}

/** The mobile navigation drawer. */
export function Drawer({ title, onClose, returnFocusRef, children }: DrawerProps) {
  return (
    <Dialog
      variant="drawer"
      title={title}
      hideTitle
      closeLabel="Close menu"
      panelId="chat-drawer"
      className="drawer-panel"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
    >
      {children}
    </Dialog>
  );
}

interface MenuButtonProps {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly expanded: boolean;
  readonly onClick: () => void;
}

/** The mobile-only control that opens the drawer. */
export function MenuButton({ buttonRef, expanded, onClick }: MenuButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="button-secondary menu-button"
      aria-label="Open menu"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls="chat-drawer"
      onClick={onClick}
    >
      <span aria-hidden="true">☰</span>
    </button>
  );
}
