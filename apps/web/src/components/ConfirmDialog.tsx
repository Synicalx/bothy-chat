// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useRef, type ReactNode } from 'react';

import { Dialog } from './Drawer';

interface ConfirmDialogProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly confirmLabel: string;
  readonly busyLabel?: string;
  readonly cancelLabel?: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly danger?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * A small confirmation surface built on the shared modal. Focus starts on
 * Cancel, so a destructive action always needs a deliberate second click.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  cancelLabel = 'Cancel',
  busy,
  error,
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      title={title}
      onClose={busy ? () => undefined : onCancel}
      initialFocusRef={cancelRef}
      className="confirm-dialog"
    >
      <div className="confirm-dialog-body">{children}</div>
      {error !== null && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions confirm-dialog-actions">
        <button
          type="button"
          className={danger ? 'button-danger' : undefined}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
        </button>
        <button
          ref={cancelRef}
          type="button"
          className="button-secondary"
          onClick={onCancel}
          disabled={busy}
        >
          {cancelLabel}
        </button>
      </div>
    </Dialog>
  );
}
