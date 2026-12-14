// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Secret redaction for anything the CLIs print.
 *
 * Command output is relayed only after passing through `redact`. Values are
 * never placed in command arguments; they reach Wrangler through stdin.
 */

import type { SetupConfig } from './config.ts';

export function secretValuesFromConfig(config: SetupConfig): readonly string[] {
  return values(
    config.setupToken,
    config.totpEncKey,
    config.klipyApiKey,
    config.vapidPrivateKey,
  );
}

export function secretValuesFromEnv(
  env: Readonly<Record<string, string>>,
): readonly string[] {
  return values(
    env.SETUP_TOKEN ?? '',
    env.TOTP_ENC_KEY ?? '',
    env.KLIPY_API_KEY ?? '',
    env.VAPID_PRIVATE_KEY ?? '',
  );
}

function values(...candidates: ReadonlyArray<string | null | undefined>): readonly string[] {
  return candidates.filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
}

export function redact(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const secret of secrets) {
    output = output.replaceAll(secret, '[redacted]');
  }
  return output;
}

export type LogSink = (message: string) => void;

export function createSafeLogger(sink: LogSink, secrets: readonly string[]): LogSink {
  return (message: string) => sink(redact(message, secrets));
}
