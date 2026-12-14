// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Command execution for setup/deploy. Tests inject a `CommandRunner` that
 * records invocations and returns canned output; production uses spawnSync
 * with `pnpm` from PATH.
 *
 * A command's `input` is its stdin payload. It is never part of the argv and
 * must never be rendered into logs by callers.
 */

import { spawnSync } from 'node:child_process';

export interface CommandInvocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  /** Stdin payload, used only for `wrangler secret put`. Never log this. */
  readonly input?: string;
}

export interface CommandResult {
  /** Exit status, or null when the command could not be started. */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Spawn-level error text when status is null. */
  readonly error?: string;
}

export interface CommandRunner {
  run(invocation: CommandInvocation): CommandResult;
}

export function pnpmCommand(): string {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

/** A human-readable command line that never includes stdin. */
export function commandText(invocation: CommandInvocation): string {
  return [invocation.command, ...invocation.args].map(shellQuote).join(' ');
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

export function createProcessRunner(): CommandRunner {
  return {
    run(invocation: CommandInvocation): CommandResult {
      try {
        const result = spawnSync(invocation.command, [...invocation.args], {
          cwd: invocation.cwd,
          env: process.env,
          input: invocation.input ?? '',
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        });

        if (result.error !== undefined) {
          return {
            status: null,
            stdout: toText(result.stdout),
            stderr: toText(result.stderr),
            error: result.error.message,
          };
        }

        return {
          status: result.status,
          stdout: toText(result.stdout),
          stderr: toText(result.stderr),
        };
      } catch (error) {
        return {
          status: null,
          stdout: '',
          stderr: '',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

function toText(value: string | Buffer | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  return typeof value === 'string' ? value : value.toString('utf8');
}

/** Combined captured output with blank lines collapsed. */
export function resultOutput(result: CommandResult): string {
  return [result.stdout, result.stderr, result.error ?? '']
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n');
}
