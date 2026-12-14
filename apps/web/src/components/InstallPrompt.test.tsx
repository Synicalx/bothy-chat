// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InstallPrompt } from './InstallPrompt';
import {
  INSTALL_DISMISSED_KEY,
  INSTALL_IOS_INSTRUCTIONS,
  markInstallDismissed,
  readInstallDismissed,
  shouldShowInstallBanner,
} from '../pwa/install';

type InstallOutcome = 'accepted' | 'dismissed';

/** jsdom in this setup has no Storage, so tests install a tiny in-memory one. */
class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }
}

class FakeInstallPromptEvent extends Event {
  readonly platforms: readonly string[] = ['web'];
  readonly userChoice: Promise<{
    readonly outcome: InstallOutcome;
    readonly platform: string;
  }>;
  readonly prompt: () => Promise<void>;

  constructor(
    prompt: () => Promise<void> = vi.fn(async () => undefined),
    outcome: InstallOutcome = 'accepted',
  ) {
    super('beforeinstallprompt', { cancelable: true });
    this.prompt = prompt;
    this.userChoice = Promise.resolve({ outcome, platform: 'web' });
  }
}

function dispatchInstallPrompt(
  prompt?: () => Promise<void>,
  outcome?: InstallOutcome,
): FakeInstallPromptEvent {
  const event = new FakeInstallPromptEvent(prompt, outcome);
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function stubDesktop(): void {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
}

function stubIos(): void {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
}

function renderPrompt(serverName = 'Example Chat') {
  return render(<InstallPrompt serverName={serverName} />);
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: new MemoryStorage(),
  });
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('install banner visibility helpers', () => {
  it('shows for an installable browser prompt and for iOS', () => {
    expect(
      shouldShowInstallBanner({
        dismissed: false,
        standalone: false,
        ios: false,
        hasPrompt: true,
      }),
    ).toBe(true);
    expect(
      shouldShowInstallBanner({
        dismissed: false,
        standalone: false,
        ios: true,
        hasPrompt: false,
      }),
    ).toBe(true);
  });

  it('stays hidden when dismissed, installed, or not installable', () => {
    const base = {
      dismissed: false,
      standalone: false,
      ios: false,
      hasPrompt: true,
    };
    expect(shouldShowInstallBanner({ ...base, dismissed: true })).toBe(false);
    expect(shouldShowInstallBanner({ ...base, standalone: true })).toBe(false);
    expect(shouldShowInstallBanner({ ...base, hasPrompt: false })).toBe(false);
  });

  it('reads and writes the dismissal flag defensively', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(readInstallDismissed(storage)).toBe(false);
    markInstallDismissed(storage);
    expect(store.get(INSTALL_DISMISSED_KEY)).toBe('1');
    expect(readInstallDismissed(storage)).toBe(true);
    expect(readInstallDismissed(null)).toBe(false);
  });
});

describe('InstallPrompt', () => {
  it('renders nothing on a desktop browser without an install prompt', () => {
    stubDesktop();

    const { container } = renderPrompt();

    expect(container).toBeEmptyDOMElement();
  });

  it('uses the configured server name in the banner copy', async () => {
    stubDesktop();

    renderPrompt();
    dispatchInstallPrompt();

    expect(
      await screen.findByRole('complementary', { name: 'Install Example Chat' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Add Example Chat to your home screen for quicker access.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Bothy/)).not.toBeInTheDocument();
  });

  it('shows Chromium instructions and installs from the captured event', async () => {
    stubDesktop();
    const user = userEvent.setup();
    const prompt = vi.fn(async () => undefined);

    renderPrompt();
    const event = dispatchInstallPrompt(prompt);

    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByText('Install Example Chat')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText('Install Example Chat')).not.toBeInTheDocument(),
    );
    expect(window.localStorage.getItem(INSTALL_DISMISSED_KEY)).toBe('1');
  });

  it('dismisses the banner and remembers it across mounts', async () => {
    stubDesktop();
    const user = userEvent.setup();

    const first = renderPrompt();
    dispatchInstallPrompt();
    expect(await screen.findByText('Install Example Chat')).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Dismiss install prompt' }),
    );

    expect(screen.queryByText('Install Example Chat')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(INSTALL_DISMISSED_KEY)).toBe('1');

    first.unmount();
    renderPrompt();
    dispatchInstallPrompt();
    expect(screen.queryByText('Install Example Chat')).not.toBeInTheDocument();
  });

  it('shows the Share sheet instructions on iOS without an Install button', () => {
    stubIos();

    renderPrompt();

    expect(screen.getByText(INSTALL_IOS_INSTRUCTIONS)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Install' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dismiss install prompt' }),
    ).toBeInTheDocument();
  });

  it('stays hidden on iOS when already installed', () => {
    stubIos();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );

    const { container } = renderPrompt();

    expect(container).toBeEmptyDOMElement();
  });
});
