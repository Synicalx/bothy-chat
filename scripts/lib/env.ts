// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * `.env` loading and shape validation for the M10 scripts.
 *
 * The parser deliberately does not write into `process.env`. Setup and deploy
 * read only the repo-root `.env` so a stray shell variable cannot silently
 * change a deployment. Errors name keys, never values.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { CliError } from './errors.ts';

export const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
export const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Parse a small, dependency-free subset of dotenv syntax. */
export function parseEnvFile(contents: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    const assignment = line.startsWith('export ') ? line.slice('export '.length).trimStart() : line;
    const separator = assignment.indexOf('=');
    if (separator <= 0) {
      throw new CliError(
        `Invalid .env line ${index + 1}: expected KEY=value. Comments must start with # on their own line.`,
      );
    }

    const key = assignment.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new CliError(`Invalid .env variable name on line ${index + 1}.`);
    }

    const rawValue = assignment.slice(separator + 1).trim();
    values[key] = parseEnvValue(rawValue, index + 1);
  }

  return values;
}

function parseEnvValue(raw: string, lineNumber: number): string {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) {
      throw new CliError(`Unterminated double-quoted value in .env line ${lineNumber}.`);
    }
    const inner = raw.slice(1, -1);
    return inner.replace(/\\(.)/g, (_match, character: string) => {
      switch (character) {
        case 'n':
          return '\n';
        case 'r':
          return '\r';
        case 't':
          return '\t';
        case '"':
          return '"';
        case '\\':
          return '\\';
        default:
          return character;
      }
    });
  }

  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) {
      throw new CliError(`Unterminated single-quoted value in .env line ${lineNumber}.`);
    }
    return raw.slice(1, -1);
  }

  // Unquoted values are trimmed but otherwise preserved. Do not strip inline
  // comments: a base64 secret may legitimately contain '#', and corrupting a
  // secret is worse than requiring comments on their own line.
  return raw;
}

export function loadEnvFile(
  repoRoot: string,
  filename = '.env',
): Readonly<Record<string, string>> {
  const filePath = path.join(repoRoot, filename);
  let contents: string;

  try {
    contents = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      throw new CliError(
        `${filename} not found at ${filePath}. Copy .env.example to .env and fill in the required values.`,
      );
    }
    throw new CliError(
      `Could not read ${filename} at ${filePath}: ${errorMessage(error)}. Check its permissions and retry.`,
    );
  }

  return parseEnvFile(contents);
}

export function isExactHttpOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * Standard base64 with correct padding, returning the decoded byte length or
 * null. Mirrors the Worker's config validation without importing zod or Worker
 * types into the scripts.
 */
export function base64ByteLength(value: string): number | null {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    return null;
  }
  try {
    return Buffer.from(value, 'base64').length;
  } catch {
    return null;
  }
}

/** Base64url without padding, returning decoded bytes or null. */
export function base64UrlToBytes(value: string): Buffer | null {
  if (!BASE64URL_PATTERN.test(value)) {
    return null;
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const remainder = padded.length % 4;
  if (remainder === 1) {
    return null;
  }
  const normalized = remainder === 0 ? padded : `${padded}${'='.repeat(4 - remainder)}`;
  if (!BASE64_PATTERN.test(normalized)) {
    return null;
  }
  try {
    return Buffer.from(normalized, 'base64');
  } catch {
    return null;
  }
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
