// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { AuditEntry } from '../api/schemas';

const AUDIT_ACTION_LABEL: Readonly<Record<string, string>> = {
  'channel.create': 'Created channel',
  'channel.patch': 'Updated channel',
  'invite.create': 'Created invite',
  'invite.revoke': 'Revoked invite',
  'member.remove': 'Removed member',
  'member.reset': 'Created reset link',
  'member.role': 'Changed role',
};

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** Human-readable labels for known actions; unknown actions stay raw. */
export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] ?? action;
}

/** Placeholder for an audit row whose account no longer exists. */
export function auditActor(actor: string): string {
  return actor === '' ? 'Unknown admin' : actor;
}

export function formatAuditTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : DATE_FORMAT.format(date);
}

interface AuditListProps {
  readonly entries: readonly AuditEntry[];
}

/**
 * Newest-first audit rows. The server never puts codes, reset links, tokens,
 * keys, or IP addresses in these entries, and this list adds none.
 */
export function AuditList({ entries }: AuditListProps) {
  return (
    <ol className="audit-list" aria-label="Audit log">
      {entries.map((entry) => (
        <li className="audit-row" key={entry.id}>
          <span className="audit-action">{auditActionLabel(entry.action)}</span>
          <span className="audit-actor">{auditActor(entry.actor)}</span>
          {entry.target !== null && entry.target !== '' && (
            <span className="audit-target">{entry.target}</span>
          )}
          <time className="audit-time" dateTime={entry.createdAt}>
            {formatAuditTime(entry.createdAt)}
          </time>
        </li>
      ))}
    </ol>
  );
}
