// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useState } from 'react';

import type { SyncService, SyncState } from './service';

/**
 * Starts a `SyncService` for the lifetime of a component and returns its latest
 * snapshot. One component should own the service; hand it down as a prop to the
 * rest of the chat UI.
 *
 * Passing `null` (for example before login) leaves the hook idle.
 */
export function useSyncService(service: SyncService | null): SyncState | null {
  const [state, setState] = useState<SyncState | null>(() =>
    service === null ? null : service.getState(),
  );

  useEffect(() => {
    if (service === null) {
      setState(null);
      return;
    }

    setState(service.getState());
    service.start(setState);

    return () => {
      service.stop();
    };
  }, [service]);

  return state;
}
