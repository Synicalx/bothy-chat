// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MemberSummary } from '../api/endpoints';

function byDisplayOrder(left: MemberSummary, right: MemberSummary): number {
  if (left.role !== right.role) {
    return left.role === 'admin' ? -1 : 1;
  }
  return left.username.localeCompare(right.username);
}

interface MemberListProps {
  readonly members: readonly MemberSummary[];
  readonly currentAccountId: number;
  /** Keeps the waiting list quiet without hiding who is on the server. */
  readonly dimmed?: boolean;
}

/** A plain account list: username, role tag, "you", and a removed tag. */
export function MemberList({
  members,
  currentAccountId,
  dimmed = false,
}: MemberListProps) {
  const ordered = [...members].sort(byDisplayOrder);

  return (
    <ul
      className={`member-list${dimmed ? ' member-list-dimmed' : ''}`}
      aria-label="Members"
    >
      {ordered.map((member) => {
        const disabled = member.status === 'disabled';
        return (
          <li
            key={member.id}
            className={`member-row${disabled ? ' member-row-disabled' : ''}`}
          >
            <span className="member-name">{member.username}</span>
            {member.role === 'admin' && <span className="member-tag">admin</span>}
            {member.id === currentAccountId && (
              <span className="member-tag member-you">you</span>
            )}
            {disabled && <span className="member-tag">removed</span>}
          </li>
        );
      })}
    </ul>
  );
}
