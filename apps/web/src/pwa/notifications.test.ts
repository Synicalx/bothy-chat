// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { describe, expect, it } from 'vitest';

import {
  NOTIFICATION_BODY,
  NOTIFICATION_FALLBACK_TITLE,
  notificationTitle,
} from './notifications';

describe('push notification copy', () => {
  it('uses the configured server name in the title', () => {
    expect(notificationTitle('Example Chat')).toBe('Example Chat · New message');
  });

  it('falls back to a generic title when config is unreachable', () => {
    expect(notificationTitle(null)).toBe('New message');
    expect(NOTIFICATION_FALLBACK_TITLE).toBe('New message');
  });

  it('keeps the generic body free of an instance name', () => {
    expect(NOTIFICATION_BODY).toBe('Open the app to read it.');
    expect(NOTIFICATION_BODY).not.toMatch(/bothy/i);
    expect(NOTIFICATION_BODY).not.toMatch(/example chat/i);
  });
});
