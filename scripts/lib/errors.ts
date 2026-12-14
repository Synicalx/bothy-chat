// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Shared error type for the M10 setup and deploy CLIs.
 *
 * Messages are shown to the operator, so callers must never include secret
 * values, full environment contents, or raw secret stdin in one.
 */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}
