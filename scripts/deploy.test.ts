// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type {
  CommandInvocation,
  CommandResult,
  CommandRunner,
} from './lib/command.ts';
import { runDeploy, type DeployOptions } from './deploy.ts';

const SLUG = 'bothy';
const ORIGIN = 'https://chat.example.com';
const SETUP_TOKEN = 'deploy-test-setup-token-must-not-leak';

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

function ok(stdout = ''): CommandResult {
  return { status: 0, stdout, stderr: '' };
}

function failure(stderr: string, status = 1): CommandResult {
  return { status, stdout: '', stderr };
}

function createTempRepo(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'bothy-deploy-'));
  writeFileSync(
    path.join(directory, '.env'),
    `INSTANCE_SLUG=${SLUG}\nALLOWED_ORIGIN=${ORIGIN}\nSETUP_TOKEN=${SETUP_TOKEN}\n`,
  );
  writeFileSync(path.join(directory, 'wrangler.toml'), 'name = "bothy-api"\n');
  return directory;
}

function cleanup(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

function keys(runner: RecordingRunner): readonly string[] {
  return runner.invocations.map((invocation) => invocation.args.join(' '));
}

function run(repoRoot: string, runner: CommandRunner, extra: Partial<DeployOptions> = {}) {
  const logs: string[] = [];
  const result = runDeploy({
    repoRoot,
    runner,
    log: (line) => logs.push(line),
    ...extra,
  });
  return { result, logs };
}

test('deploy builds, deploys the Worker, then Pages and prints URLs', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner(() => ok());
  try {
    const { result, logs } = run(directory, runner);

    assert.deepEqual(keys(runner), [
      '--filter @bothy/web build',
      '--filter @bothy/api run deploy',
      `exec wrangler pages deploy apps/web/dist --project-name ${SLUG} --branch main --commit-dirty=true`,
    ]);
    assert.equal(result.appUrl, ORIGIN);
    assert.equal(result.setupUrl, `${ORIGIN}/setup`);
    assert.equal(result.pagesProject, SLUG);

    const output = logs.join('\n');
    assert.match(output, /Deploy complete/);
    assert.match(output, /App:   https:\/\/chat\.example\.com/);
    assert.match(output, /Setup: https:\/\/chat\.example\.com\/setup/);
    assert.equal(output.includes(SETUP_TOKEN), false);
  } finally {
    cleanup(directory);
  }
});

test('deploy never provisions, migrates, or uploads secrets', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner(() => ok());
  try {
    run(directory, runner);
    const commandKeys = keys(runner);
    assert.equal(commandKeys.some((key) => key.includes('d1 ')), false);
    assert.equal(commandKeys.some((key) => key.includes('secret put')), false);
    assert.equal(commandKeys.some((key) => key.includes('r2 bucket')), false);
    assert.equal(commandKeys.some((key) => key.includes('pages project create')), false);
  } finally {
    cleanup(directory);
  }
});

test('deploy requires INSTANCE_SLUG before running anything', () => {
  const directory = createTempRepo();
  writeFileSync(path.join(directory, '.env'), `ALLOWED_ORIGIN=${ORIGIN}\n`);
  const runner = new RecordingRunner(() => ok());
  try {
    assert.throws(() => runDeploy({ repoRoot: directory, runner, log: () => {} }), /INSTANCE_SLUG is required/);
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('deploy requires a valid ALLOWED_ORIGIN', () => {
  const directory = createTempRepo();
  writeFileSync(path.join(directory, '.env'), `INSTANCE_SLUG=${SLUG}\nALLOWED_ORIGIN=${ORIGIN}/\n`);
  const runner = new RecordingRunner(() => ok());
  try {
    assert.throws(
      () => runDeploy({ repoRoot: directory, runner, log: () => {} }),
      /ALLOWED_ORIGIN must be an exact http\(s\) origin/,
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('deploy requires the setup-generated wrangler.toml', () => {
  const directory = createTempRepo();
  rmSync(path.join(directory, 'wrangler.toml'));
  const runner = new RecordingRunner(() => ok());
  try {
    assert.throws(
      () => runDeploy({ repoRoot: directory, runner, log: () => {} }),
      /wrangler\.toml is missing.*Run "pnpm run setup" first/,
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});

test('a failed web build stops before the API and Pages deploys', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner((invocation) =>
    invocation.args.join(' ') === '--filter @bothy/web build'
      ? failure('TypeScript error.')
      : ok(),
  );
  try {
    assert.throws(() => runDeploy({ repoRoot: directory, runner, log: () => {} }), /Building the web app failed/);
    assert.deepEqual(keys(runner), ['--filter @bothy/web build']);
  } finally {
    cleanup(directory);
  }
});

test('a failed API deploy stops before Pages', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner((invocation) =>
    invocation.args.join(' ') === '--filter @bothy/api run deploy'
      ? failure('Worker deploy failed.')
      : ok(),
  );
  try {
    assert.throws(
      () => runDeploy({ repoRoot: directory, runner, log: () => {} }),
      /Deploying the API Worker failed/,
    );
    assert.equal(keys(runner).length, 2);
    assert.equal(keys(runner).some((key) => key.includes('pages deploy')), false);
  } finally {
    cleanup(directory);
  }
});

test('deploy failure output redacts configured secrets', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner(() =>
    failure(`unexpected output included ${SETUP_TOKEN}`),
  );
  try {
    assert.throws(
      () => runDeploy({ repoRoot: directory, runner, log: () => {} }),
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

test('deploy uses a custom slug for the Pages project', () => {
  const directory = createTempRepo();
  writeFileSync(
    path.join(directory, '.env'),
    `INSTANCE_SLUG=team-chat\nALLOWED_ORIGIN=https://team.example.com\n`,
  );
  const runner = new RecordingRunner(() => ok());
  try {
    const { result } = run(directory, runner);
    assert.equal(result.pagesProject, 'team-chat');
    assert.ok(
      keys(runner).includes(
        'exec wrangler pages deploy apps/web/dist --project-name team-chat --branch main --commit-dirty=true',
      ),
    );
    assert.equal(existsSync(path.join(directory, 'wrangler.toml')), true);
  } finally {
    cleanup(directory);
  }
});

test('deploy writes security.txt when SECURITY_CONTACT is set', () => {
  const directory = createTempRepo();
  const contact = 'https://github.com/example/repo/security/policy';
  writeFileSync(
    path.join(directory, '.env'),
    `INSTANCE_SLUG=${SLUG}\nALLOWED_ORIGIN=${ORIGIN}\nSECURITY_CONTACT=${contact}\n`,
  );
  const runner = new RecordingRunner(() => ok());
  try {
    const { logs } = run(directory, runner);
    const file = path.join(directory, 'apps/web/dist/.well-known/security.txt');
    assert.equal(existsSync(file), true);
    const body = readFileSync(file, 'utf8');
    assert.match(body, new RegExp(`^Contact: ${contact}$`, 'm'));
    assert.match(body, new RegExp(`^Canonical: ${ORIGIN}/\\.well-known/security\\.txt$`, 'm'));
    assert.match(logs.join('\n'), /wrote \.well-known\/security\.txt/);
  } finally {
    cleanup(directory);
  }
});

test('deploy omits security.txt when SECURITY_CONTACT is unset', () => {
  const directory = createTempRepo();
  const runner = new RecordingRunner(() => ok());
  try {
    run(directory, runner);
    assert.equal(
      existsSync(path.join(directory, 'apps/web/dist/.well-known/security.txt')),
      false,
    );
  } finally {
    cleanup(directory);
  }
});

test('deploy rejects an invalid SECURITY_CONTACT before running anything', () => {
  const directory = createTempRepo();
  writeFileSync(
    path.join(directory, '.env'),
    `INSTANCE_SLUG=${SLUG}\nALLOWED_ORIGIN=${ORIGIN}\nSECURITY_CONTACT=security@example.com\n`,
  );
  const runner = new RecordingRunner(() => ok());
  try {
    assert.throws(
      () => runDeploy({ repoRoot: directory, runner, log: () => {} }),
      /SECURITY_CONTACT must be a mailto: or https: URL/,
    );
    assert.equal(runner.invocations.length, 0);
  } finally {
    cleanup(directory);
  }
});
