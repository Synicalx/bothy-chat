// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useState } from 'react';

import type { PollingTransport, TransportState } from '../transport/polling';

/**
 * Starts one `PollingTransport` for the lifetime of a component and returns
 * its latest snapshot. The transport owns the sync loop and the outbox loop,
 * so this hook is the single place the signed-in shell starts and stops them.
 *
 * Passing `null` leaves the hook idle.
 */
export function useTransportState(
  transport: PollingTransport | null,
): TransportState | null {
  const [state, setState] = useState<TransportState | null>(() =>
    transport === null ? null : transport.getState(),
  );

  useEffect(() => {
    if (transport === null) {
      setState(null);
      return;
    }

    setState(transport.getState());
    const unsubscribe = transport.subscribe(setState);
    transport.start();

    return () => {
      unsubscribe();
      transport.stop();
    };
  }, [transport]);

  return state;
}
