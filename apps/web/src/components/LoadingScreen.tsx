// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.

/**
 * The one small, consistent loading surface used while booting, opening the
 * chat shell, or redirecting between onboarding screens.
 */
export function LoadingScreen() {
  return (
    <section className="card boot-card" role="status" aria-live="polite">
      <p className="loading-text">Loading</p>
    </section>
  );
}
