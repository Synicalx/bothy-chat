#!/usr/bin/env node
// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
/**
 * Bothy M10 setup: provision Cloudflare resources and generate wrangler.toml.
 *
 *   node scripts/setup.ts [--force] [--dry-run]
 *
 * Reads only the repo-root `.env`. Secrets are never printed and never appear
 * in argv; `wrangler secret put` receives each value on stdin.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  commandText,
  createProcessRunner,
  pnpmCommand,
  resultOutput,
  type CommandInvocation,
  type CommandResult,
  type CommandRunner,
} from './lib/command.ts';
import {
  parseSetupConfig,
  resourceNames,
  type SetupConfig,
} from './lib/config.ts';
import { errorMessage, loadEnvFile } from './lib/env.ts';
import { CliError } from './lib/errors.ts';
import {
  createSafeLogger,
  redact,
  secretValuesFromConfig,
  secretValuesFromEnv,
  type LogSink,
} from './lib/redact.ts';
import {
  renderWranglerToml,
  validateWranglerTemplate,
  writeWranglerTomlAtomic,
  type WranglerTomlValues,
} from './lib/toml.ts';

export interface SetupOptions {
  readonly repoRoot?: string;
  readonly runner?: CommandRunner;
  readonly log?: LogSink;
  readonly force?: boolean;
  readonly dryRun?: boolean;
}

export interface SetupResult {
  readonly appUrl: string;
  readonly setupUrl: string;
  readonly wranglerTomlPath: string;
  readonly dryRun: boolean;
}

const HELP = `Usage: node scripts/setup.ts [--force] [--dry-run]

  --force     Regenerate an existing wrangler.toml (only that file; data is
              never deleted).
  --dry-run   Validate .env and Wrangler login, then print intended commands
              and writes without changing anything.
  --help      Show this help.

Reads required SETUP_TOKEN, TOTP_ENC_KEY, and ALLOWED_ORIGIN from .env, plus
optional INSTANCE_SLUG (default bothy), SERVER_NAME (default Chat),
ALLOW_SELF_PASSWORD_CHANGE (default false), KLIPY_API_KEY, VAPID_PUBLIC_KEY,
VAPID_PRIVATE_KEY, and VAPID_SUBJECT.

The script idempotently creates or reuses D1 <slug>, R2 <slug>-media and
<slug>-media-preview, and the Pages project <slug>; writes the ignored
wrangler.toml from wrangler.example.toml; applies remote migrations; and uploads
secrets through wrangler secret put stdin. Next: pnpm run deploy.`;

export function runSetup(options: SetupOptions = {}): SetupResult {
  const repoRoot = options.repoRoot ?? path.resolve(import.meta.dirname, '..');
  const sink: LogSink = options.log ?? ((message: string) => console.log(message));
  const env = loadEnvFile(repoRoot);
  const config = parseSetupConfig(env);
  const secrets = secretValuesFromConfig(config);
  const log = createSafeLogger(sink, secrets);

  const names = resourceNames(config.instanceSlug);
  const wranglerTomlPath = path.join(repoRoot, 'wrangler.toml');
  const templatePath = path.join(repoRoot, 'wrangler.example.toml');

  if (
    existsSync(wranglerTomlPath) &&
    options.force !== true &&
    options.dryRun !== true
  ) {
    throw new CliError(
      `wrangler.toml already exists at ${wranglerTomlPath}. Refusing to overwrite it without --force.`,
    );
  }

  const template = readTemplate(templatePath);
  validateWranglerTemplate(template);

  if (config.vapidPublicKey !== null && config.vapidPrivateKey === null) {
    log('Warning: VAPID_PUBLIC_KEY is set without VAPID_PRIVATE_KEY; Web Push stays disabled.');
  } else if (config.vapidPublicKey === null && config.vapidPrivateKey !== null) {
    log('Warning: VAPID_PRIVATE_KEY is set without VAPID_PUBLIC_KEY; Web Push stays disabled.');
  }

  const runner = options.runner ?? createProcessRunner();

  if (options.dryRun === true) {
    checkWranglerLogin(runner, repoRoot, log, secrets);
    log('Dry run: no files or Cloudflare resources will be changed.');
    const planned: ReadonlyArray<{ command: CommandInvocation; note?: string }> = [
      { command: wranglerInvocation(['whoami'], repoRoot) },
      { command: wranglerInvocation(['d1', 'list', '--json'], repoRoot) },
      {
        command: wranglerInvocation(['d1', 'create', names.databaseName], repoRoot),
        note: 'only if not listed',
      },
      {
        command: wranglerInvocation(['r2', 'bucket', 'create', names.mediaBucket], repoRoot),
        note: 'already exists is success',
      },
      {
        command: wranglerInvocation(['r2', 'bucket', 'create', names.previewBucket], repoRoot),
        note: 'already exists is success',
      },
      { command: wranglerInvocation(['pages', 'project', 'list', '--json'], repoRoot) },
      {
        command: wranglerInvocation(
          ['pages', 'project', 'create', names.pagesProject, '--production-branch', 'main'],
          repoRoot,
        ),
        note: 'only if not listed',
      },
      {
        command: wranglerInvocation(
          [
            'd1',
            'migrations',
            'apply',
            names.databaseName,
            '--remote',
            '--config',
            'wrangler.toml',
          ],
          repoRoot,
        ),
      },
    ];
    log('Planned commands:');
    for (const entry of planned) {
      const suffix = entry.note === undefined ? '' : `   # ${entry.note}`;
      log(`  ${commandText(entry.command)}${suffix}`);
    }
    log(`  ${commandText(secretInvocation('SETUP_TOKEN', repoRoot))}   # value via stdin, hidden`);
    log(`  ${commandText(secretInvocation('TOTP_ENC_KEY', repoRoot))}   # value via stdin, hidden`);
    if (config.klipyApiKey !== null) {
      log(`  ${commandText(secretInvocation('KLIPY_API_KEY', repoRoot))}   # value via stdin, hidden`);
    }
    if (config.vapidPrivateKey !== null) {
      log(
        `  ${commandText(secretInvocation('VAPID_PRIVATE_KEY', repoRoot))}   # value via stdin, hidden`,
      );
    }
    log(`Would write ${wranglerTomlPath} from ${templatePath}.`);
    log('The generated file keeps the active [triggers] crons = ["17 3 * * *"].');
    printSummary(config, log, true);
    return {
      appUrl: config.allowedOrigin,
      setupUrl: `${config.allowedOrigin}/setup`,
      wranglerTomlPath,
      dryRun: true,
    };
  }

  checkWranglerLogin(runner, repoRoot, log, secrets);
  const databaseId = ensureD1Database(runner, repoRoot, config, log, secrets);

  ensureR2Bucket(runner, repoRoot, names.mediaBucket, log, secrets);
  ensureR2Bucket(runner, repoRoot, names.previewBucket, log, secrets);
  ensurePagesProject(runner, repoRoot, names.pagesProject, log, secrets);

  const values: WranglerTomlValues = {
    workerName: names.workerName,
    instanceSlug: config.instanceSlug,
    serverName: config.serverName,
    allowSelfPasswordChange: config.allowSelfPasswordChange,
    allowedOrigin: config.allowedOrigin,
    d1DatabaseName: names.databaseName,
    d1DatabaseId: databaseId,
    mediaBucketName: names.mediaBucket,
    previewBucketName: names.previewBucket,
    vapidPublicKey: config.vapidPublicKey,
    vapidSubject: config.vapidSubject,
  };
  const contents = renderWranglerToml(template, values);
  writeWranglerTomlAtomic(wranglerTomlPath, contents);
  log(`Wrote ${path.relative(repoRoot, wranglerTomlPath)}.`);

  applyMigrations(runner, repoRoot, names.databaseName, log, secrets);

  uploadSecret(runner, repoRoot, 'SETUP_TOKEN', config.setupToken, log, secrets);
  uploadSecret(runner, repoRoot, 'TOTP_ENC_KEY', config.totpEncKey, log, secrets);
  if (config.klipyApiKey !== null) {
    uploadSecret(runner, repoRoot, 'KLIPY_API_KEY', config.klipyApiKey, log, secrets);
  }
  if (config.vapidPrivateKey !== null) {
    uploadSecret(runner, repoRoot, 'VAPID_PRIVATE_KEY', config.vapidPrivateKey, log, secrets);
  }

  printSummary(config, log, false);
  return {
    appUrl: config.allowedOrigin,
    setupUrl: `${config.allowedOrigin}/setup`,
    wranglerTomlPath,
    dryRun: false,
  };
}

function printSummary(config: SetupConfig, log: LogSink, dryRun: boolean): void {
  log(dryRun ? 'Dry run complete.' : 'Setup complete.');
  log(`  App:   ${config.allowedOrigin}`);
  log(`  Setup: ${config.allowedOrigin}/setup`);
  log('  Next:  pnpm run deploy');
}

function readTemplate(templatePath: string): string {
  try {
    return readFileSync(templatePath, 'utf8');
  } catch (error) {
    throw new CliError(
      `Could not read wrangler.example.toml at ${templatePath}: ${errorMessage(error)}`,
    );
  }
}

function pnpmInvocation(
  args: readonly string[],
  cwd: string,
  input?: string,
): CommandInvocation {
  return {
    command: pnpmCommand(),
    args,
    cwd,
    ...(input === undefined ? {} : { input }),
  };
}

function wranglerInvocation(args: readonly string[], cwd: string): CommandInvocation {
  return pnpmInvocation(['exec', 'wrangler', ...args], cwd);
}

function secretInvocation(name: string, cwd: string, value?: string): CommandInvocation {
  return pnpmInvocation(
    ['exec', 'wrangler', 'secret', 'put', name, '--config', 'wrangler.toml'],
    cwd,
    value === undefined ? undefined : `${value}\n`,
  );
}

function checkWranglerLogin(
  runner: CommandRunner,
  repoRoot: string,
  log: LogSink,
  secrets: readonly string[],
): void {
  const result = runner.run(wranglerInvocation(['whoami'], repoRoot));
  const output = resultOutput(result);
  const lower = output.toLowerCase();

  if (result.status === null) {
    throw new CliError(
      'Could not run pnpm. Install pnpm and project dependencies, then retry.' +
        failureDetail(result, secrets),
    );
  }

  const notLoggedIn =
    lower.includes('not logged in') ||
    lower.includes('not authenticated') ||
    lower.includes('please run `wrangler login`') ||
    lower.includes('please run wrangler login');
  const wranglerMissing = lower.includes('command "wrangler" not found') ||
    lower.includes("command 'wrangler' not found") ||
    lower.includes('wrangler: not found');

  if (result.status !== 0 || notLoggedIn) {
    if (wranglerMissing) {
      throw new CliError(
        'Wrangler is not available. Run "pnpm install", then "pnpm wrangler login", and retry.' +
          failureDetail(result, secrets),
      );
    }
    throw new CliError(
      'Wrangler is not logged in. Run "pnpm wrangler login", then retry.' +
        failureDetail(result, secrets),
    );
  }

  log('Wrangler login OK.');
}

interface D1Listing {
  readonly name: string;
  readonly id: string;
}

function ensureD1Database(
  runner: CommandRunner,
  repoRoot: string,
  config: SetupConfig,
  log: LogSink,
  secrets: readonly string[],
): string {
  const listResult = runner.run(wranglerInvocation(['d1', 'list', '--json'], repoRoot));
  const listing = parseD1List(listResult, config.instanceSlug, secrets);
  const existing = listing.find((entry) => entry.name === config.instanceSlug);

  if (existing !== undefined) {
    log(`D1 database "${config.instanceSlug}" already exists.`);
    return existing.id;
  }

  const createResult = runner.run(
    wranglerInvocation(['d1', 'create', config.instanceSlug], repoRoot),
  );
  if (createResult.status === 0) {
    const databaseId = parseD1CreateId(createResult);
    if (databaseId === null) {
      throw new CliError(
        `Created D1 database "${config.instanceSlug}" but could not determine its database_id from Wrangler output. Add it to wrangler.toml manually or rerun setup.`,
      );
    }
    log(`Created D1 database "${config.instanceSlug}".`);
    return databaseId;
  }

  if (isAlreadyExists(resultOutput(createResult))) {
    const retryResult = runner.run(wranglerInvocation(['d1', 'list', '--json'], repoRoot));
    const retryListing = parseD1List(retryResult, config.instanceSlug, secrets);
    const raced = retryListing.find((entry) => entry.name === config.instanceSlug);
    if (raced !== undefined) {
      log(`D1 database "${config.instanceSlug}" already exists.`);
      return raced.id;
    }
  }

  throw new CliError(
    `Could not create D1 database "${config.instanceSlug}".` +
      failureDetail(createResult, secrets),
  );
}

function parseD1List(
  result: CommandResult,
  slug: string,
  secrets: readonly string[],
): readonly D1Listing[] {
  if (result.status !== 0) {
    throw new CliError(
      `Could not list D1 databases. Check Wrangler login and retry.` +
        failureDetail(result, secrets),
    );
  }

  const document =
    parseJsonDocument(result.stdout) ??
    parseJsonDocument(result.stderr) ??
    parseJsonDocument(resultOutput(result));
  if (document === null) {
    throw new CliError(
      'Could not parse the D1 database list from Wrangler output. Rerun setup after updating Wrangler.',
    );
  }

  const rows = extractArray(document, ['result', 'databases', 'd1_databases', 'results']);
  if (rows === null) {
    throw new CliError(
      'Wrangler returned an unexpected D1 database list. Rerun setup after updating Wrangler.',
    );
  }

  const entries: D1Listing[] = [];
  for (const row of rows) {
    if (!isRecord(row)) {
      continue;
    }
    const name = firstString(row, ['name', 'database_name']);
    const id = firstString(row, ['uuid', 'database_id', 'id']);
    if (name !== null && id !== null && name === slug) {
      entries.push({ name, id });
    }
  }
  return entries;
}

function parseD1CreateId(result: CommandResult): string | null {
  const output = resultOutput(result);
  const document =
    parseJsonDocument(result.stdout) ??
    parseJsonDocument(result.stderr) ??
    parseJsonDocument(output);
  if (document !== null) {
    const id = findD1Id(document, 0);
    if (id !== null) {
      return id;
    }
  }

  const jsonMatch = /"database_id"\s*:\s*"([^"]+)"/i.exec(output);
  if (jsonMatch !== null && jsonMatch[1] !== undefined && jsonMatch[1] !== '') {
    return jsonMatch[1];
  }
  const tomlMatch = /database_id\s*=\s*"([^"]+)"/i.exec(output);
  if (tomlMatch !== null && tomlMatch[1] !== undefined && tomlMatch[1] !== '') {
    return tomlMatch[1];
  }
  return null;
}

function findD1Id(value: unknown, depth: number): string | null {
  if (depth > 4) {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const id = findD1Id(item, depth + 1);
      if (id !== null) {
        return id;
      }
    }
    return null;
  }
  if (!isRecord(value)) {
    return null;
  }

  const name = firstString(value, ['database_name', 'name']);
  const databaseId = firstString(value, ['database_id']);
  if (databaseId !== null) {
    return databaseId;
  }
  const uuid = firstString(value, ['uuid']);
  if (name !== null && uuid !== null) {
    return uuid;
  }

  for (const key of ['d1_databases', 'result', 'database', 'databases']) {
    const nested = value[key];
    if (nested !== undefined) {
      const id = findD1Id(nested, depth + 1);
      if (id !== null) {
        return id;
      }
    }
  }
  return null;
}

function ensureR2Bucket(
  runner: CommandRunner,
  repoRoot: string,
  bucketName: string,
  log: LogSink,
  secrets: readonly string[],
): void {
  const result = runner.run(wranglerInvocation(['r2', 'bucket', 'create', bucketName], repoRoot));
  if (result.status === 0) {
    log(`Created R2 bucket "${bucketName}".`);
    return;
  }
  if (isAlreadyExists(resultOutput(result))) {
    log(`R2 bucket "${bucketName}" already exists.`);
    return;
  }
  throw new CliError(
    `Could not create R2 bucket "${bucketName}". Check R2 is enabled and the login has permission.` +
      failureDetail(result, secrets),
  );
}

function ensurePagesProject(
  runner: CommandRunner,
  repoRoot: string,
  projectName: string,
  log: LogSink,
  secrets: readonly string[],
): void {
  const listResult = runner.run(
    wranglerInvocation(['pages', 'project', 'list', '--json'], repoRoot),
  );
  if (listResult.status !== 0) {
    throw new CliError(
      'Could not list Cloudflare Pages projects. Check Wrangler login and retry.' +
        failureDetail(listResult, secrets),
    );
  }

  const projects = parsePagesProjectNames(
    listResult.stdout.trim() !== '' ? listResult.stdout : resultOutput(listResult),
  );
  if (projects.includes(projectName)) {
    log(`Pages project "${projectName}" already exists.`);
    return;
  }

  const createResult = runner.run(
    wranglerInvocation(
      ['pages', 'project', 'create', projectName, '--production-branch', 'main'],
      repoRoot,
    ),
  );
  if (createResult.status === 0) {
    log(`Created Pages project "${projectName}".`);
    return;
  }
  if (isAlreadyExists(resultOutput(createResult))) {
    log(`Pages project "${projectName}" already exists.`);
    return;
  }
  throw new CliError(
    `Could not create Pages project "${projectName}". Check the login has Pages permission.` +
      failureDetail(createResult, secrets),
  );
}

function parsePagesProjectNames(output: string): readonly string[] {
  const document = parseJsonDocument(output);
  if (document !== null) {
    const rows = extractArray(document, ['result', 'projects', 'pages_projects']);
    if (rows !== null) {
      const names: string[] = [];
      for (const row of rows) {
        if (!isRecord(row)) {
          continue;
        }
        const name = firstString(row, ['project_name', 'name', 'projectName']);
        if (name !== null) {
          names.push(name);
        }
      }
      return names;
    }
    if (isRecord(document)) {
      const name = firstString(document, ['project_name', 'name']);
      if (name !== null) {
        return [name];
      }
    }
  }

  // Older Wrangler versions print a table instead of JSON. Parse the first
  // cell of each row so a substring such as "bothy-extra" never matches.
  const names = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    if (line.includes('│') || line.includes('|')) {
      const cells = line.split(/[│|]/);
      const first = (cells[1] ?? '').trim();
      if (first !== '' && first !== 'Project Name' && !/^[┌└├─]+$/.test(first)) {
        names.add(first);
      }
    }
    const rowMatch = /^\s*([a-z0-9][a-z0-9-]{0,62})\s+(https:\/\/[^\s]+\.pages\.dev)/i.exec(line);
    if (rowMatch !== null && rowMatch[1] !== undefined) {
      names.add(rowMatch[1]);
    }
  }
  return [...names];
}

function applyMigrations(
  runner: CommandRunner,
  repoRoot: string,
  databaseName: string,
  log: LogSink,
  secrets: readonly string[],
): void {
  const result = runner.run(
    wranglerInvocation(
      ['d1', 'migrations', 'apply', databaseName, '--remote', '--config', 'wrangler.toml'],
      repoRoot,
    ),
  );
  if (result.status !== 0) {
    throw new CliError(
      'Applying remote D1 migrations failed. wrangler.toml was written, but no secrets were uploaded. Fix the migration error and rerun "pnpm run setup --force".' +
        failureDetail(result, secrets),
    );
  }
  log('Applied remote D1 migrations.');
}

function uploadSecret(
  runner: CommandRunner,
  repoRoot: string,
  name: string,
  value: string,
  log: LogSink,
  secrets: readonly string[],
): void {
  const result = runner.run(secretInvocation(name, repoRoot, value));
  if (result.status !== 0) {
    throw new CliError(
      `Uploading secret ${name} failed. Earlier setup steps may already be complete; fix the error and rerun "pnpm run setup --force". The value was passed on stdin and was not printed.` +
        failureDetail(result, secrets),
    );
  }
  log(`Uploaded secret ${name} (value hidden).`);
}

function failureDetail(result: CommandResult, secrets: readonly string[]): string {
  const output = redact(resultOutput(result), secrets).trim();
  if (output === '') {
    return '';
  }
  const limited = output.length > 1_500 ? `${output.slice(0, 1_500)}…` : output;
  return `\n${limited}`;
}

function isAlreadyExists(output: string): boolean {
  const lower = output.toLowerCase();
  return lower.includes('already exists') || lower.includes('already exist');
}

function parseJsonDocument(text: string): unknown | null {
  const trimmed = text.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '').trim();
  if (trimmed === '') {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Wrangler prints a short human message before some JSON bodies.
  }

  const start = trimmed.search(/[[{]/);
  const end = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
  if (start < 0 || end <= start) {
    return null;
  }
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

function extractArray(
  value: unknown,
  keys: readonly string[],
): readonly unknown[] | null {
  if (Array.isArray(value)) {
    return value;
  }
  if (!isRecord(value)) {
    return null;
  }
  for (const key of keys) {
    const candidate = value[key];
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  return null;
}

function firstString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') {
      return value;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseArgs(argv: readonly string[]): { force: boolean; dryRun: boolean; help: boolean } {
  let force = false;
  let dryRun = false;
  let help = false;

  for (const argument of argv) {
    if (argument === '--') {
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      help = true;
      continue;
    }
    if (argument === '--force') {
      force = true;
      continue;
    }
    if (argument === '--dry-run') {
      dryRun = true;
      continue;
    }
    throw new CliError(`Unknown argument "${argument}". Run with --help for usage.`);
  }

  return { force, dryRun, help };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  try {
    const parsed = parseArgs(argv);
    if (parsed.help) {
      console.log(HELP);
      return 0;
    }

    runSetup({ force: parsed.force, dryRun: parsed.dryRun });
    return 0;
  } catch (error) {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    console.error(`setup: ${redact(errorMessage(error), loadSecretsForError(repoRoot))}`);
    return 1;
  }
}

function loadSecretsForError(repoRoot: string): readonly string[] {
  try {
    return secretValuesFromEnv(loadEnvFile(repoRoot));
  } catch {
    return [];
  }
}

const invokedPath = process.argv[1];
const isMain =
  invokedPath !== undefined &&
  path.resolve(invokedPath) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  process.exitCode = main();
}
