// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Raw asset imports used by tests and future build-time tooling. Vite provides
 * the string contents for `?raw` imports; this declaration keeps TypeScript
 * strict without an `any`.
 */
declare module '*?raw' {
  const content: string;
  export default content;
}
