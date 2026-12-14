// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Repository scan for committed secrets and instance-specific values.
 *
 * Run directly with Node's built-in TypeScript support:
 *
 *   pnpm check:repo
 *
 * The scanner only looks at tracked files. It reports the rule and path for
 * every finding, never the matched value, so CI logs cannot leak a secret even
 * when the check fails. `REPO_FORBIDDEN_TERMS` adds optional case-insensitive
 * terms for an operator's own names or domains; they are never printed.
 *
 * The real work lives in `scanTrackedFiles()` so tests can pass fixtures. The
 * CLI below only enumerates `git ls-files -z` and reads each file.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCAN_RULES = {
  sensitivePath: 'sensitive_path',
  privateKey: 'private_key',
  cloudflareApiToken: 'cloudflare_api_token',
  secretAssignment: 'secret_assignment',
  cloudflareAccountId: 'cloudflare_account_id',
  d1DatabaseId: 'd1_database_id',
  forbiddenTerm: 'forbidden_term',
} as const;

export type ScanRule = (typeof SCAN_RULES)[keyof typeof SCAN_RULES];

export interface TrackedFile {
  readonly path: string;
  readonly content: string;
}

export interface ScanOptions {
  /** Operator-specific names or domains, matched case-insensitively. */
  readonly forbiddenTerms?: readonly string[];
}

export interface Finding {
  readonly rule: ScanRule;
  readonly path: string;
}

const SECRET_NAMES = [
  'SETUP_TOKEN',
  'TOTP_ENC_KEY',
  'KLIPY_API_KEY',
  'VAPID_PRIVATE_KEY',
  'VAPID_PUBLIC_KEY',
] as const;

const CLOUDFLARE_TOKEN_NAMES = ['CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN'] as const;

const TEMPLATE_BASENAMES = new Set([
  '.env.example',
  'wrangler.example.toml',
]);

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.dev.vars',
  'wrangler.toml',
  'wrangler.json',
  'wrangler.jsonc',
]);

const SENSITIVE_SUFFIXES = ['.pem', '.key', '.p12'];

const PRIVATE_KEY_PATTERN =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;

const ACCOUNT_ID_PATTERN = /\b[a-f0-9]{32}\b/gi;

/** Wrangler writes `(hash: <32 hex>)` into generated type files. */
const HASH_ANNOTATION_PATTERN = /\bhash:\s*[a-f0-9]{32}\b/gi;

const D1_DATABASE_ID_PATTERN =
  /\bdatabase_id\b\s*[:=]\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|`([^`\r\n]*)`|([^\s#]+))/gi;

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^replace[_-]?with/i,
  /^your[_-]/i,
  /^example/i,
  /^placeholder/i,
  /^changeme/i,
  /^redacted/i,
  /^dummy/i,
  /^fake/i,
  /^sample/i,
  /^test/i,
  /^not[_-]a[_-]real/i,
  /^x{3,}$/i,
  /^0{8,}$/,
  /^(?:null|undefined|true|false)$/i,
];

function basename(filePath: string): string {
  const parts = filePath.replaceAll('\\', '/').split('/');
  return parts[parts.length - 1] ?? '';
}

function normalisePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').toLowerCase();
}

function isTypeScriptOrJavaScript(filePath: string): boolean {
  return /\.[cm]?[jt]sx?$/i.test(filePath);
}

/** Test files, test directories, fixtures, and committed templates. */
function isAllowlistedPath(filePath: string): boolean {
  const normalised = normalisePath(filePath);
  const base = basename(normalised);

  if (TEMPLATE_BASENAMES.has(base)) {
    return true;
  }

  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(base)) {
    return true;
  }

  if (/^vitest\.config\.[cm]?[jt]s$/.test(base)) {
    return true;
  }

  if (
    /(?:^|\/)(?:test|tests|__tests__|fixtures|test-vectors)(?:\/|$)/.test(
      normalised,
    )
  ) {
    return true;
  }

  return false;
}

function isSensitivePath(filePath: string): boolean {
  const base = basename(normalisePath(filePath));

  if (TEMPLATE_BASENAMES.has(base)) {
    return false;
  }

  if (SENSITIVE_BASENAMES.has(base)) {
    return true;
  }

  if (base.startsWith('.dev.vars.') || base.startsWith('.env.')) {
    return true;
  }

  return SENSITIVE_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

function isPlaceholderValue(value: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * A high-signal value: a literal token, not an empty field, placeholder,
 * environment reference, type name, or code expression. Values with whitespace
 * are treated as prose (for example the `KEY_MESSAGES` strings in config.ts).
 */
function isRealSecretValue(
  value: string,
  allowBareIdentifier = false,
): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 4096) {
    return false;
  }
  if (/\s/.test(trimmed)) {
    return false;
  }
  if (isPlaceholderValue(trimmed)) {
    return false;
  }

  // Shell/CI templates ($VAR, ${VAR}, {{ ... }}), angle-bracket placeholders,
  // and environment lookups are not committed values.
  if (/^[$<{]/.test(trimmed)) {
    return false;
  }
  if (/^(?:process\.env|env\.|os\.environ|import\.meta|Deno\.env)\b/.test(trimmed)) {
    return false;
  }

  // In colon-style config (TOML/YAML/object literals), a bare identifier is a
  // variable or type reference. An env-style `NAME=value` value is allowed to
  // be all letters because real tokens (including some VAPID keys) are too.
  if (
    !allowBareIdentifier &&
    /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed)
  ) {
    return false;
  }

  // Function calls, object literals, and arrow functions are code.
  if (/[(){}]|=>/.test(trimmed)) {
    return false;
  }

  return true;
}

/** The value part of a `NAME=value` assignment, or null when it is prose. */
function equalsValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // Do not mistake `NAME == value` or `NAME => value` for an assignment.
  if (trimmed.startsWith('=') || trimmed.startsWith('>')) {
    return null;
  }

  const quote = trimmed[0];
  if (quote === '"' || quote === "'" || quote === '`') {
    const end = trimmed.indexOf(quote, 1);
    if (end === -1) {
      return null;
    }
    const value = trimmed.slice(1, end);
    return isRealSecretValue(value, true) ? value : null;
  }

  const token = trimmed.split(/[\s#]/)[0] ?? '';
  return isRealSecretValue(token, true) ? token : null;
}

function assignmentValues(
  content: string,
  names: readonly string[],
  allowBareIdentifiersForUnquotedColon = false,
): string[] {
  const namePattern = names.join('|');
  const equalsPattern = new RegExp(
    `\\b(?:${namePattern})\\b[ \\t]*=[ \\t]*([^\\r\\n]*)`,
    'gi',
  );
  const colonPattern = new RegExp(
    `\\b(?:${namePattern})\\b[ \\t]*:[ \\t]*(?:"([^"\\r\\n]*)"|'([^'\\r\\n]*)'|\`([^\`\\r\\n]*)\`|([^\\s,;{}\\r\\n]+))`,
    'gi',
  );

  const values: string[] = [];

  for (const match of content.matchAll(equalsPattern)) {
    const value = equalsValue(match[1] ?? '');
    if (value !== null) {
      values.push(value);
    }
  }

  for (const match of content.matchAll(colonPattern)) {
    const quoted = match[1] ?? match[2] ?? match[3];
    const unquoted = match[4];

    if (quoted !== undefined) {
      // A quoted literal is a value even when it happens to look like an
      // identifier. Prose messages still fail the whitespace check.
      if (isRealSecretValue(quoted, true)) {
        values.push(quoted);
      }
    } else if (
      unquoted !== undefined &&
      isRealSecretValue(unquoted, allowBareIdentifiersForUnquotedColon)
    ) {
      values.push(unquoted);
    }
  }

  return values;
}

function d1DatabaseIdValues(content: string): string[] {
  const values: string[] = [];

  for (const match of content.matchAll(D1_DATABASE_ID_PATTERN)) {
    const quoted = match[1] ?? match[2] ?? match[3];
    const unquoted = match[4];

    if (quoted !== undefined) {
      if (isRealSecretValue(quoted, true)) {
        values.push(quoted);
      }
    } else if (unquoted !== undefined && isRealSecretValue(unquoted)) {
      values.push(unquoted);
    }
  }

  return values;
}

function containsForbiddenTerm(
  content: string,
  terms: readonly string[],
): boolean {
  if (terms.length === 0) {
    return false;
  }

  const lower = content.toLowerCase();
  return terms.some((term) => lower.includes(term));
}

/**
 * Scan tracked file fixtures. Paths are repository-relative, with forward
 * slashes. Binary content (a null byte) is skipped for content rules, though
 * the sensitive-path rule still applies.
 */
export function scanTrackedFiles(
  entries: readonly TrackedFile[],
  options: ScanOptions = {},
): Finding[] {
  const findings = new Map<string, Finding>();
  const forbiddenTerms = (options.forbiddenTerms ?? [])
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term.length > 0);

  function add(rule: ScanRule, filePath: string): void {
    const key = `${rule}\u0000${filePath}`;
    if (!findings.has(key)) {
      findings.set(key, { rule, path: filePath });
    }
  }

  for (const entry of entries) {
    if (isSensitivePath(entry.path)) {
      add(SCAN_RULES.sensitivePath, entry.path);
    }

    if (entry.content.includes('\u0000')) {
      continue;
    }

    if (PRIVATE_KEY_PATTERN.test(entry.content)) {
      add(SCAN_RULES.privateKey, entry.path);
    }

    if (
      assignmentValues(entry.content, CLOUDFLARE_TOKEN_NAMES, true).length > 0
    ) {
      add(SCAN_RULES.cloudflareApiToken, entry.path);
    }

    if (
      !isAllowlistedPath(entry.path) &&
      assignmentValues(
        entry.content,
        SECRET_NAMES,
        // In code, an unquoted colon value is usually a variable reference.
        !isTypeScriptOrJavaScript(entry.path),
      ).length > 0
    ) {
      add(SCAN_RULES.secretAssignment, entry.path);
    }

    if (!isAllowlistedPath(entry.path)) {
      const contentWithoutHashes = entry.content.replace(
        HASH_ANNOTATION_PATTERN,
        '',
      );
      const accountIds = [...contentWithoutHashes.matchAll(ACCOUNT_ID_PATTERN)];
      if (accountIds.length > 0) {
        add(SCAN_RULES.cloudflareAccountId, entry.path);
      }
    }

    if (
      !isAllowlistedPath(entry.path) &&
      d1DatabaseIdValues(entry.content).length > 0
    ) {
      add(SCAN_RULES.d1DatabaseId, entry.path);
    }

    if (containsForbiddenTerm(entry.content, forbiddenTerms)) {
      add(SCAN_RULES.forbiddenTerm, entry.path);
    }
  }

  return [...findings.values()];
}

/** Format findings as `rule: path` lines. Never include a matched value. */
export function formatFindings(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `${finding.rule}: ${finding.path}`)
    .join('\n');
}

export function parseForbiddenTerms(raw: string | undefined): string[] {
  if (raw === undefined) {
    return [];
  }

  const seen = new Set<string>();
  const terms: string[] = [];

  for (const part of raw.split(',')) {
    const term = part.trim();
    const lower = term.toLowerCase();
    if (term.length > 0 && !seen.has(lower)) {
      seen.add(lower);
      terms.push(term);
    }
  }

  return terms;
}

function loadTrackedFiles(): TrackedFile[] {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();

  const listing = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });

  const relativePaths = listing.split('\u0000').filter((item) => item.length > 0);

  return relativePaths.map((relativePath) => {
    const bytes = readFileSync(path.resolve(root, relativePath));
    return {
      path: relativePath.replaceAll('\\', '/'),
      // A null byte is a reliable binary signal. Skip its content but keep the
      // path so the sensitive-path rule still applies.
      content: bytes.includes(0) ? '' : bytes.toString('utf8'),
    };
  });
}

function main(): void {
  let files: TrackedFile[];
  try {
    files = loadTrackedFiles();
  } catch {
    console.error('check-repo: unable to enumerate tracked files with git');
    process.exitCode = 1;
    return;
  }

  const findings = scanTrackedFiles(files, {
    forbiddenTerms: parseForbiddenTerms(process.env.REPO_FORBIDDEN_TERMS),
  });

  if (findings.length === 0) {
    return;
  }

  process.stdout.write(`${formatFindings(findings)}\n`);
  process.exitCode = 1;
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  path.resolve(invokedPath) === fileURLToPath(import.meta.url)
) {
  main();
}
