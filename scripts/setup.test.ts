// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type {
  CommandInvocation,
  CommandResult,
  CommandRunner,
} from './lib/command.ts';
import { parseEnvFile } from './lib/env.ts';
import { runSetup, type SetupOptions } from './setup.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TEMPLATE = readFileSync(path.join(REPO_ROOT, 'wrangler.example.toml'), 'utf8');
const SLUG = 'bothy';
const SETUP_TOKEN = 'test-setup-token-value-do-not-print';
const TOTP_KEY = Buffer.alloc(32, 7).toString('base64');
const KLIPY_KEY = 'test-klipy-public-key';
const VAPID_PRIVATE_KEY = Buffer.alloc(32, 3).toString('base64url');
const VAPID_PUBLIC_KEY = Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, 5)]).toString(
  'base64url',
);
const D1_ID = '11111111-1111-4111-8111-111111111111';
const D1_CREATED_ID = '22222222-2222-4222-8222-222222222222';

type Handler = (invocation: CommandInvocation) => CommandResult;

class RecordingRunner implements CommandRunner {
  readonly invocations: CommandInvocation[] = [];
  readonly handler: Handler;

  constructor(handler: Handler) {
    this.handler = handler;
  }

  run(invocation: CommandInvocation): CommandResult {
    this.invocations.push(invocation);
    return this.handler(invocation);
  }
}

interface CannedOptions {
  readonly slug?: string;
  readonly d1?: 'existing' | 'create' | 'create-no-id';
  readonly pages?: 'existing' | 'create' | 'create-race';
  readonly r2?: 'create' | 'exists' | 'fail';
  readonly failWhoami?: boolean;
  readonly failMigrations?: boolean;
}

function ok(stdout = ''): CommandResult {
  return { status: 0, stdout, stderr: '' };
}

function failure(stderr: string, status = 1): CommandResult {
  return { status, stdout: '', stderr };
}

function cannedRunner(options: CannedOptions = {}): RecordingRunner {
  const slug = options.slug ?? SLUG;
  const d1Mode = options.d1 ?? 'existing';
  const pagesMode = options.pages ?? 'existing';
  const r2Mode = options.r2 ?? 'create';

  return new RecordingRunner((invocation) => {
    const sub = invocation.args.slice(2).join(' ');

    if (sub === 'whoami') {
      return options.failWhoami === true
        ? failure('You are not authenticated. Please run `wrangler login`.')
        : ok('You are logged in with an account.');
    }

    if (sub === 'd1 list --json') {
      const rows = d1Mode === 'existing' ? [{ uuid: D1_ID, name: slug }] : [];
      return ok(JSON.stringify(rows));
    }

    if (sub === `d1 create ${slug}`) {
      if (d1Mode === 'create-no-id') {
        return ok(`✅ Successfully created DB '${slug}' in region WEUR`);
      }
      return ok(`✅ Successfully created DB '${slug}' in region WEUR

{
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "${slug}",
      "database_id": "${D1_CREATED_ID}"
    }
  ]
}`);
    }

    if (sub === `r2 bucket create ${slug}-media` || sub === `r2 bucket create ${slug}-media-preview`) {
      if (r2Mode === 'fail') {
        return failure('R2 is not enabled for this account.');
      }
      if (r2Mode === 'exists') {
        return failure('The bucket you tried to create already exists.');
      }
      return ok('Created bucket.');
    }

    if (sub === 'pages project list --json') {
      const rows =
        pagesMode === 'existing'
          ? [{ project_name: slug, production_url: `https://${slug}.pages.dev` }]
          : [];
      return ok(JSON.stringify(rows));
    }

    if (sub === `pages project create ${slug} --production-branch main`) {
      if (pagesMode === 'create-race') {
        return failure('A project with this name already exists.');
      }
      return ok('Created project.');
    }

    if (sub === `d1 migrations apply ${slug} --remote --config wrangler.toml`) {
      return options.failMigrations === true
        ? failure('Migration 0001_init.sql failed.')
        : ok('Applied migrations.');
    }

    if (sub.startsWith('secret put ')) {
      return ok('Success! Uploaded secret.');
    }

    throw new Error(`unexpected command in test: pnpm ${invocation.args.join(' ')}`);
  });
}

function createTempRepo(): string {
  return mkdtempSync(path.join(tmpdir(), 'bothy-setup-'));
}

function cleanup(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

function writeEnv(directory: string, values: Readonly<Record<string, string>>): void {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  writeFileSync(path.join(directory, '.env'), `${lines.join('\n')}\n`);
}

function baseEnv(overrides: Readonly<Record<string, string>> = {}): Record<string, string> {
  return {
    SETUP_TOKEN,
    TOTP_ENC_KEY: TOTP_KEY,
    ALLOWED_ORIGIN: 'https://chat.example.com',
    ...overrides,
  };
}

function writeTemplate(directory: string): void {
  writeFileSync(path.join(directory, 'wrangler.example.toml'), TEMPLATE);
}

function tempWranglerFiles(directory: string): readonly string[] {
  return readdirSync(directory).filter(
    (name) => /^wrangler\.\d+\.\d+\.toml$/.test(name),
  );
}

function prepareRepo(): string {
  const directory = createTempRepo();
  writeEnv(directory, baseEnv());
  writeTemplate(directory);
  return directory;
}

function run(repoRoot: string, runner: CommandRunner, extra: Partial<SetupOptions> = {}) {
  const logs: string[] = [];
  const result = runSetup({
    repoRoot,
    runner,
    log: (line) => logs.push(line),
    ...extra,
  });
  return { result, logs };
}

function keys(runner: RecordingRunner): readonly string[] {
  return runner.invocations.map((invocation) => invocation.args.slice(2).join(' '));
}

function secretInvocations(runner: RecordingRunner): readonly CommandInvocation[] {
  return runner.invocations.filter((invocation) =>
    invocation.args.slice(2).join(' ').startsWith('secret put '),
  );
}

test('parseEnvFile supports comments, export, quoting, and values with #', () => {
  const parsed = parseEnvFile(`
# comment
export ALPHA=value
QUOTED="line\\nwith \\"quotes\\""
SINGLE='literal # value'
HASH=abc#def
EMPTY=
`);
  assert.equal(parsed.ALPHA, 'value');
  assert.equal(parsed.QUOTED, 'line\nwith "quotes"');
  assert.equal(parsed.SINGLE, 'literal # value');
  assert.equal(parsed.HASH, 'abc#def');
  assert.equal(parsed.EMPTY, '');
});

test('missing .env fails before any command or file write', () => {
  const directory = createTempRepo();
  const runner = cannedRunner();
  try {
    assert.throws(() => runSetup({ repoRoot: directory, runner, log: () => {} }), /\.env not found/);
    assert.equal(runner.invocations.length, 0);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), false);
  } finally {
    cleanup(directory);
  }
});

test('missing required env values names keys and never echoes a present secret', () => {
  const directory = createTempRepo();
  writeEnv(directory, { SETUP_TOKEN: 'super-secret-token' });
  writeTemplate(directory);
  const runner = cannedRunner();
  try {
    assert.throws(
      () => runSetup({ repoRoot: directory, runner, log: () => {} }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Missing required \.env values: TOTP_ENC_KEY, ALLOWED_ORIGIN/);
        assert.equal(error.message.includes('super-secret-token'), false);
        return true;
      },
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('bad origin is rejected without running commands', () => {
  const directory = createTempRepo();
  writeEnv(directory, baseEnv({ ALLOWED_ORIGIN: 'https://chat.example.com/' }));
  writeTemplate(directory);
  const runner = cannedRunner();
  try {
    assert.throws(
      () => runSetup({ repoRoot: directory, runner, log: () => {} }),
      /ALLOWED_ORIGIN must be an exact http\(s\) origin/,
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('bad TOTP_ENC_KEY is rejected without running commands', () => {
  const directory = createTempRepo();
  writeEnv(directory, baseEnv({ TOTP_ENC_KEY: 'not-a-32-byte-base64-value' }));
  writeTemplate(directory);
  const runner = cannedRunner();
  try {
    assert.throws(
      () => runSetup({ repoRoot: directory, runner, log: () => {} }),
      /TOTP_ENC_KEY must be base64 of exactly 32 bytes/,
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('--dry-run validates login, prints intended actions, and mutates nothing', () => {
  const directory = prepareRepo();
  const runner = cannedRunner();
  try {
    const { result, logs } = run(directory, runner, { dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(runner.invocations.length, 1);
    assert.deepEqual(keys(runner), ['whoami']);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), false);
    assert.deepEqual(tempWranglerFiles(directory), []);

    const output = logs.join('\n');
    assert.match(output, /no files or Cloudflare resources will be changed/);
    assert.match(output, /d1 migrations apply bothy --remote --config wrangler.toml/);
    assert.match(output, /secret put SETUP_TOKEN --config wrangler.toml/);
    assert.match(output, /https:\/\/chat\.example\.com\/setup/);
    assert.equal(output.includes(SETUP_TOKEN), false);
    assert.equal(output.includes(TOTP_KEY), false);
  } finally {
    cleanup(directory);
  }
});

test('--dry-run on an existing wrangler.toml validates without --force and leaves it unchanged', () => {
  const directory = prepareRepo();
  const existing = 'name = "keep-this-file"\n';
  writeFileSync(path.join(directory, 'wrangler.toml'), existing);
  const runner = cannedRunner();
  try {
    const { logs } = run(directory, runner, { dryRun: true });
    assert.deepEqual(keys(runner), ['whoami']);
    assert.equal(readFileSync(path.join(directory, 'wrangler.toml'), 'utf8'), existing);
    assert.match(logs.join('\n'), /Would write .*wrangler\.toml/);
  } finally {
    cleanup(directory);
  }
});

test('D1 reuse writes a complete wrangler.toml and uses the existing database id', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ d1: 'existing' });
  try {
    run(directory, runner);
    const generated = readFileSync(path.join(directory, 'wrangler.toml'), 'utf8');

    assert.match(generated, /^name = "bothy-api"$/m);
    assert.match(generated, /^SERVER_NAME = "Chat"$/m);
    assert.match(generated, /^INSTANCE_SLUG = "bothy"$/m);
    assert.match(generated, /^ALLOW_SELF_PASSWORD_CHANGE = "false"$/m);
    assert.match(generated, /^ALLOWED_ORIGIN = "https:\/\/chat\.example\.com"$/m);
    assert.match(generated, /^database_name = "bothy"$/m);
    assert.match(generated, new RegExp(`^database_id = "${D1_ID}"$`, 'm'));
    assert.match(generated, /^bucket_name = "bothy-media"$/m);
    assert.match(generated, /^preview_bucket_name = "bothy-media-preview"$/m);
    assert.match(generated, /crons = \["17 3 \* \* \*"\]/);
    assert.equal(generated.includes('REPLACE_WITH'), false);
    assert.equal(generated.includes('bothy-media-example'), false);
    assert.equal(generated.includes(SETUP_TOKEN), false);
    assert.equal(generated.includes(TOTP_KEY), false);
    assert.equal(generated.includes('VAPID_PRIVATE_KEY ='), false);

    const commandKeys = keys(runner);
    assert.equal(commandKeys.includes('d1 create bothy'), false);
  } finally {
    cleanup(directory);
  }
});

test('D1 create parses the returned database id and runs before migrations', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ d1: 'create' });
  try {
    run(directory, runner);
    const generated = readFileSync(path.join(directory, 'wrangler.toml'), 'utf8');
    assert.match(generated, new RegExp(`^database_id = "${D1_CREATED_ID}"$`, 'm'));

    const commandKeys = keys(runner);
    assert.ok(commandKeys.includes('d1 create bothy'));
    assert.ok(
      commandKeys.indexOf('d1 list --json') < commandKeys.indexOf('d1 create bothy'),
    );
  } finally {
    cleanup(directory);
  }
});

test('D1 create without a parseable id fails loudly and does not continue', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ d1: 'create-no-id' });
  try {
    assert.throws(
      () => run(directory, runner),
      /could not determine its database_id from Wrangler output/,
    );
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), false);
    assert.equal(keys(runner).some((key) => key.startsWith('d1 migrations apply')), false);
    assert.equal(secretInvocations(runner).length, 0);
  } finally {
    cleanup(directory);
  }
});

test('R2 and Pages already-existing results are treated as success', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ r2: 'exists', pages: 'existing' });
  try {
    const { logs } = run(directory, runner);
    const output = logs.join('\n');
    assert.match(output, /R2 bucket "bothy-media" already exists/);
    assert.match(output, /R2 bucket "bothy-media-preview" already exists/);
    assert.match(output, /Pages project "bothy" already exists/);
    assert.equal(keys(runner).includes('pages project create bothy --production-branch main'), false);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), true);
  } finally {
    cleanup(directory);
  }
});

test('Pages create race treats an already-exists error as success', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ pages: 'create-race' });
  try {
    const { logs } = run(directory, runner);
    assert.match(logs.join('\n'), /Pages project "bothy" already exists/);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), true);
  } finally {
    cleanup(directory);
  }
});

test('a fatal R2 error stops setup before writing wrangler.toml or touching secrets', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ r2: 'fail' });
  try {
    assert.throws(() => run(directory, runner), /Could not create R2 bucket "bothy-media"/);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), false);
    assert.equal(keys(runner).some((key) => key.startsWith('d1 migrations apply')), false);
    assert.equal(secretInvocations(runner).length, 0);
  } finally {
    cleanup(directory);
  }
});

test('an existing wrangler.toml requires --force, which overwrites atomically', () => {
  const directory = prepareRepo();
  writeFileSync(path.join(directory, 'wrangler.toml'), 'name = "old"\n');
  const noRunner = cannedRunner();
  try {
    assert.throws(
      () => runSetup({ repoRoot: directory, runner: noRunner, log: () => {} }),
      /Refusing to overwrite it without --force/,
    );
    assert.equal(noRunner.invocations.length, 0);

    const runner = cannedRunner();
    run(directory, runner, { force: true });
    const generated = readFileSync(path.join(directory, 'wrangler.toml'), 'utf8');
    assert.equal(generated.includes('name = "old"'), false);
    assert.match(generated, /^name = "bothy-api"$/m);
    assert.deepEqual(tempWranglerFiles(directory), []);
  } finally {
    cleanup(directory);
  }
});

test('optional KLIPY and VAPID values: public vars in TOML, private values on stdin', () => {
  const directory = createTempRepo();
  writeEnv(
    directory,
    baseEnv({
      KLIPY_API_KEY: KLIPY_KEY,
      VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: 'mailto:admin@chat.example.com',
    }),
  );
  writeTemplate(directory);
  const runner = cannedRunner();
  try {
    const { logs } = run(directory, runner);
    const generated = readFileSync(path.join(directory, 'wrangler.toml'), 'utf8');

    assert.match(generated, new RegExp(`^VAPID_PUBLIC_KEY = "${VAPID_PUBLIC_KEY}"$`, 'm'));
    assert.match(generated, /^VAPID_SUBJECT = "mailto:admin@chat\.example\.com"$/m);
    assert.equal(generated.includes(VAPID_PRIVATE_KEY), false);
    assert.equal(generated.includes(KLIPY_KEY), false);

    const secretKeys = secretInvocations(runner).map((invocation) =>
      invocation.args.slice(2).join(' '),
    );
    assert.deepEqual(secretKeys, [
      'secret put SETUP_TOKEN --config wrangler.toml',
      'secret put TOTP_ENC_KEY --config wrangler.toml',
      'secret put KLIPY_API_KEY --config wrangler.toml',
      'secret put VAPID_PRIVATE_KEY --config wrangler.toml',
    ]);

    for (const invocation of secretInvocations(runner)) {
      const joined = invocation.args.join(' ');
      for (const value of [SETUP_TOKEN, TOTP_KEY, KLIPY_KEY, VAPID_PRIVATE_KEY]) {
        assert.equal(joined.includes(value), false);
      }
    }
    assert.equal(logs.join('\n').includes(VAPID_PRIVATE_KEY), false);
    assert.equal(logs.join('\n').includes(KLIPY_KEY), false);
  } finally {
    cleanup(directory);
  }
});

test('secrets use stdin, never argv, and migrations precede uploads', () => {
  const directory = prepareRepo();
  const runner = cannedRunner();
  try {
    const { logs } = run(directory, runner);
    const commandKeys = keys(runner);
    const migrationIndex = commandKeys.indexOf(
      'd1 migrations apply bothy --remote --config wrangler.toml',
    );
    const firstSecretIndex = commandKeys.findIndex((key) => key.startsWith('secret put '));

    assert.ok(migrationIndex >= 0);
    assert.ok(firstSecretIndex > migrationIndex);
    assert.ok(commandKeys.indexOf('r2 bucket create bothy-media-preview') < migrationIndex);
    assert.ok(commandKeys.indexOf('pages project list --json') < migrationIndex);

    for (const invocation of secretInvocations(runner)) {
      const name = invocation.args[4];
      const value =
        name === 'SETUP_TOKEN' ? SETUP_TOKEN : name === 'TOTP_ENC_KEY' ? TOTP_KEY : null;
      assert.ok(value !== null);
      assert.equal(invocation.args.join(' ').includes(value), false);
      assert.equal(invocation.input, `${value}\n`);
    }

    const output = logs.join('\n');
    assert.equal(output.includes(SETUP_TOKEN), false);
    assert.equal(output.includes(TOTP_KEY), false);
    assert.match(output, /https:\/\/chat\.example\.com\/setup/);
    assert.match(output, /Next:  pnpm run deploy/);
  } finally {
    cleanup(directory);
  }
});

test('a failed whoami check stops before provisioning', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ failWhoami: true });
  try {
    assert.throws(() => run(directory, runner), /Wrangler is not logged in.*wrangler login/);
    assert.deepEqual(keys(runner), ['whoami']);
  } finally {
    cleanup(directory);
  }
});

test('setup failure output redacts secret values', () => {
  const directory = prepareRepo();
  const runner = new RecordingRunner((invocation) =>
    invocation.args.slice(2).join(' ') === 'whoami'
      ? failure(`authentication failed for ${SETUP_TOKEN}`)
      : ok(),
  );
  try {
    assert.throws(
      () => runSetup({ repoRoot: directory, runner, log: () => {} }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /\[redacted\]/);
        assert.equal(error.message.includes(SETUP_TOKEN), false);
        return true;
      },
    );
  } finally {
    cleanup(directory);
  }
});

test('a failed migration stops before secret upload', () => {
  const directory = prepareRepo();
  const runner = cannedRunner({ failMigrations: true });
  try {
    assert.throws(() => run(directory, runner), /Applying remote D1 migrations failed/);
    assert.equal(secretInvocations(runner).length, 0);
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), true);
  } finally {
    cleanup(directory);
  }
});

test('custom slug drives resource names and vars', () => {
  const directory = createTempRepo();
  writeEnv(directory, baseEnv({ INSTANCE_SLUG: 'team-chat', SERVER_NAME: 'Team Chat' }));
  writeTemplate(directory);
  const runner = cannedRunner({ slug: 'team-chat', d1: 'create', pages: 'create' });
  try {
    run(directory, runner);
    const generated = readFileSync(path.join(directory, 'wrangler.toml'), 'utf8');
    assert.match(generated, /^name = "team-chat-api"$/m);
    assert.match(generated, /^SERVER_NAME = "Team Chat"$/m);
    assert.match(generated, /^INSTANCE_SLUG = "team-chat"$/m);
    assert.match(generated, /^database_name = "team-chat"$/m);
    assert.match(generated, /^bucket_name = "team-chat-media"$/m);
    assert.match(generated, /^preview_bucket_name = "team-chat-media-preview"$/m);
    assert.ok(keys(runner).includes('pages project create team-chat --production-branch main'));
  } finally {
    cleanup(directory);
  }
});
