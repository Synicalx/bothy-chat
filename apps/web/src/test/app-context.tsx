// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import type { PublicConfig } from '@bothy/shared';
import { KEY_SUITE } from '@bothy/shared/config';

import type { KeyService } from '../keys/service';
import {
  AppContext,
  type AppContextValue,
  type SessionState,
} from '../state/app';

export const testConfig: PublicConfig = {
  serverName: 'Example Chat',
  setupRequired: true,
  joinEnabled: false,
  gifEnabled: false,
  pushEnabled: false,
  selfPasswordChangeEnabled: false,
  keySuite: KEY_SUITE,
};

export function makeAppContext(
  overrides: Partial<AppContextValue> = {},
): AppContextValue {
  const base: AppContextValue = {
    config: testConfig,
    session: null,
    setSession: vi.fn(),
    setupRequired: true,
    keyMaterial: { wrappingKey: null, privateKeyBundle: null },
    setKeyMaterial: vi.fn(),
    flash: null,
    setFlash: vi.fn(),
    keyStatus: null,
    setKeyStatus: vi.fn(),
    keyService: {} as KeyService,
    completeLogin: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  };

  return { ...base, ...overrides };
}

export function sessionFor(username: string): SessionState {
  return { account: { id: 1, username, role: 'member' } };
}

export function renderWithApp(
  ui: ReactElement,
  overrides: Partial<AppContextValue> = {},
): RenderResult & { readonly context: AppContextValue } {
  const context = makeAppContext(overrides);
  const result = render(
    <AppContext.Provider value={context}>{ui}</AppContext.Provider>,
  );
  return { ...result, context };
}
