// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MouseEvent, ReactNode } from 'react';

import { navigate } from '../router';

interface AppLinkProps {
  readonly href: string;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * Internal link that uses the history router. Modified clicks and new-tab
 * gestures are left to the browser.
 */
export function AppLink({ href, children, className }: AppLinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey
    ) {
      return;
    }

    event.preventDefault();
    navigate(href);
  }

  return (
    <a href={href} className={className} onClick={handleClick}>
      {children}
    </a>
  );
}
