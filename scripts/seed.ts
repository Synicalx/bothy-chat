/**
 * Bothy M1 development seed.
 *
 * Run directly with Node's built-in TypeScript support:
 *
 *   node scripts/seed.ts                 # local D1, destructive reset + seed
 *   node scripts/seed.ts --remote --yes  # remote D1, explicit confirmation
 *
 * The local path deletes every row in dependency-safe order, then inserts one
 * admin, three members, three channels, the M1 settings, and one server key
 * version (version 1) sealed to every account. It is intentionally resettable.
 *
 * Every key-like value below is random placeholder data, not real crypto. The
 * sealed keys are shape-valid 0x02 hybrid seal blobs (version 0x02, suite 0x01,
 * 1194 bytes) so the rows look like production rows, but they cannot be opened
 * and must never be used for a decryption test. The public bundle, wrapped
 * private bundle, TOTP blob, salt, and auth hash are random placeholders too.
 *
 * This script never prints generated key material or secrets. It writes the
 * development-only preview to apps/web/.seed-preview.json, which is git-ignored
 * and served only by the Vite dev server. It is never copied into the build.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { KEY_SUITE } from '../packages/shared/config.ts';

type SeedTarget = 'local' | 'remote';

interface SeedOptions {
  readonly target: SeedTarget;
  readonly confirmed: boolean;
  readonly help: boolean;
}

const KEY_VERSION = 1;
const ADMIN_ACCOUNT_ID = 1;
const SEAL_VERSION_BYTE = 0x02;
const SEAL_SUITE_BYTE = 0x01; // xwing-v1
const XWING_PUBLIC_KEY_BYTES = 32 + 1184; // X25519 public + ML-KEM-768 encapsulation key.
const XWING_PRIVATE_PLAINTEXT_BYTES = 32 + 2400; // X25519 private + ML-KEM-768 decapsulation key.
const XCHACHA_NONCE_BYTES = 24;
const POLY1305_TAG_BYTES = 16;
const XWING_CIPHERTEXT_BYTES = 1120; // ML-KEM-768 ciphertext + X25519 ephemeral key.
const SEALED_KEY_CIPHERTEXT_BYTES = 32 + POLY1305_TAG_BYTES;
const SEALED_KEY_TOTAL_BYTES = 1194; // 0x02 | 0x01 | 1120 | 24 | 48

if (KEY_SUITE !== 'xwing-v1') {
  throw new Error(
    `scripts/seed.ts only supports the xwing-v1 suite, received ${KEY_SUITE}`,
  );
}

const ACCOUNTS = [
  { id: 1, username: 'alex', role: 'admin' },
  { id: 2, username: 'sam', role: 'member' },
  { id: 3, username: 'riley', role: 'member' },
  { id: 4, username: 'jordan', role: 'member' },
] as const;

const CHANNELS = [
  { id: 1, name: 'general', topic: 'General discussion', position: 1 },
  { id: 2, name: 'random', topic: 'Off-topic chatter', position: 2 },
  { id: 3, name: 'media', topic: 'Images, video, and files', position: 3 },
] as const;

function fail(message: string): never {
  console.error(`seed: ${message}`);
  process.exit(1);
}

function printHelp(): void {
  console.log(`Usage: node scripts/seed.ts [--local|--remote] [--yes]

  --local    Seed the local D1 database (default).
  --remote   Seed the remote D1 database. Requires --yes.
  --yes      Confirm destructive remote seeding. Alias: --confirm.
  --help     Show this help.

The seed resets the target database before inserting development data.
The database name comes from INSTANCE_SLUG, or "bothy" when it is unset.

Remote example (destructive):
  pnpm seed -- --remote --yes`);
}

function parseArgs(argv: readonly string[]): SeedOptions {
  let target: SeedTarget = 'local';
  let targetSet = false;
  let confirmed = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--') {
      // pnpm forwards the separator from `pnpm seed -- --remote`.
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }

    if (arg === '--local' || arg === '--remote') {
      const nextTarget: SeedTarget = arg === '--remote' ? 'remote' : 'local';
      if (targetSet && target !== nextTarget) {
        fail('choose either --local or --remote, not both');
      }
      target = nextTarget;
      targetSet = true;
      continue;
    }

    if (arg === '--yes' || arg === '--confirm') {
      confirmed = true;
      continue;
    }

    fail(`unknown argument "${arg}". Run with --help for usage.`);
  }

  return { target, confirmed, help };
}

function sqlText(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function randomBase64(byteLength: number): string {
  return randomBytes(byteLength).toString('base64');
}

function randomHex(byteLength: number): string {
  return randomBytes(byteLength).toString('hex');
}

/**
 * A random placeholder for a 0x01 symmetric blob:
 * version (0x01) | nonce (24) | ciphertext + tag.
 */
function placeholderSymmetricBlob(plaintextBytes: number): string {
  return Buffer.concat([
    Buffer.from([0x01]),
    randomBytes(XCHACHA_NONCE_BYTES),
    randomBytes(plaintextBytes + POLY1305_TAG_BYTES),
  ]).toString('base64');
}

/**
 * A shape-valid but entirely random 0x02 hybrid seal:
 * version (0x02) | suite (0x01) | X-Wing ciphertext (1120) | nonce (24) | ct+tag (48).
 *
 * This is test-only filler. It is not produced by X-Wing and cannot be opened.
 */
function placeholderSealedKey(): string {
  const blob = Buffer.concat([
    Buffer.from([SEAL_VERSION_BYTE, SEAL_SUITE_BYTE]),
    randomBytes(XWING_CIPHERTEXT_BYTES),
    randomBytes(XCHACHA_NONCE_BYTES),
    randomBytes(SEALED_KEY_CIPHERTEXT_BYTES),
  ]);

  if (blob.length !== SEALED_KEY_TOTAL_BYTES) {
    throw new Error('internal: sealed key placeholder has the wrong length');
  }

  return blob.toString('base64');
}

function buildSeedSql(databaseName: string, target: SeedTarget): string {
  const now = new Date().toISOString();

  // Children first, then channels, then accounts. The M1 schema has no foreign
  // keys, but this order still deletes every dependent row before its parent.
  const resetStatements = [
    'DELETE FROM messages;',
    'DELETE FROM server_keys;',
    'DELETE FROM sessions;',
    'DELETE FROM login_pending;',
    'DELETE FROM password_resets;',
    'DELETE FROM invites;',
    'DELETE FROM admin_audit;',
    'DELETE FROM media;',
    'DELETE FROM push_subscriptions;',
    'DELETE FROM rate_limits;',
    'DELETE FROM channels;',
    'DELETE FROM accounts;',
    'DELETE FROM settings;',
  ];

  const accountStatements = ACCOUNTS.map((account) => {
    const salt = randomBase64(16);
    const authKeyHash = randomHex(32);
    const publicKey = randomBase64(XWING_PUBLIC_KEY_BYTES);
    const encPrivateKey = placeholderSymmetricBlob(XWING_PRIVATE_PLAINTEXT_BYTES);
    const totpSecretEnc = placeholderSymmetricBlob(32);

    return `INSERT INTO accounts (
      id, username, role, status, salt, auth_key_hash, key_suite, public_key,
      enc_private_key, totp_secret_enc, totp_enabled, totp_last_step,
      avatar_media_id, created_at, password_changed_at
    ) VALUES (
      ${account.id}, ${sqlText(account.username)}, ${sqlText(account.role)}, 'active',
      ${sqlText(salt)}, ${sqlText(authKeyHash)}, ${sqlText(KEY_SUITE)},
      ${sqlText(publicKey)}, ${sqlText(encPrivateKey)}, ${sqlText(totpSecretEnc)},
      0, NULL, NULL, ${sqlText(now)}, NULL
    );`;
  });

  const channelStatements = CHANNELS.map(
    (channel) => `INSERT INTO channels (
      id, name, topic, position, created_by, created_at, updated_at, archived_at
    ) VALUES (
      ${channel.id}, ${sqlText(channel.name)}, ${sqlText(channel.topic)},
      ${channel.position}, ${ADMIN_ACCOUNT_ID}, ${sqlText(now)}, ${sqlText(now)}, NULL
    );`,
  );

  const serverKeyStatements = ACCOUNTS.map(
    (account) => `INSERT INTO server_keys (
      account_id, key_version, sealed_key, created_at
    ) VALUES (
      ${account.id}, ${KEY_VERSION}, ${sqlText(placeholderSealedKey())}, ${sqlText(now)}
    );`,
  );

  const settings: ReadonlyArray<readonly [string, string]> = [
    ['server.key_version', String(KEY_VERSION)],
    ['server.rotation_state', 'idle'],
    ['server.created_at', now],
    ['server.config_version', '1'],
  ];

  const settingStatements = settings.map(
    ([key, value]) =>
      `INSERT INTO settings (key, value) VALUES (${sqlText(key)}, ${sqlText(value)});`,
  );

  return [
    '-- Generated by scripts/seed.ts. Destructive development seed.',
    `-- Target: ${target} D1 database "${databaseName}".`,
    '-- Key material below is random placeholder data, not real crypto.',
    '',
    ...resetStatements,
    '',
    ...accountStatements,
    '',
    ...channelStatements,
    '',
    ...serverKeyStatements,
    '',
    ...settingStatements,
    '',
  ].join('\n');
}

function writePreview(repoRoot: string): string {
  const previewPath = path.join(repoRoot, 'apps', 'web', '.seed-preview.json');
  const preview = {
    generatedAt: new Date().toISOString(),
    channels: CHANNELS.map(({ name, topic, position }) => ({
      name,
      topic,
      position,
    })),
    members: ACCOUNTS.map(({ username, role }) => ({ username, role })),
  };

  mkdirSync(path.dirname(previewPath), { recursive: true });
  writeFileSync(previewPath, `${JSON.stringify(preview, null, 2)}\n`);
  return previewPath;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    printHelp();
    return;
  }

  if (options.target === 'remote' && !options.confirmed) {
    fail(
      'remote seeding is destructive and requires --yes. Run: pnpm seed -- --remote --yes',
    );
  }

  const databaseName = (process.env.INSTANCE_SLUG ?? '').trim() || 'bothy';
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(databaseName)) {
    fail(
      `INSTANCE_SLUG "${databaseName}" is not a valid D1 database name. Use lowercase letters, digits, and hyphens.`,
    );
  }

  const repoRoot = path.resolve(import.meta.dirname, '..');
  const configPath = path.join(repoRoot, 'wrangler.toml');
  if (!existsSync(configPath)) {
    fail(
      'wrangler.toml is missing. Copy wrangler.example.toml to wrangler.toml and configure the D1 binding first.',
    );
  }

  if (options.target === 'remote') {
    console.warn(
      `WARNING: this replaces every row in the remote D1 database "${databaseName}".`,
    );
  }

  const sql = buildSeedSql(databaseName, options.target);
  const tempDirectory = path.join(repoRoot, '.wrangler', 'tmp');
  const tempFile = path.join(
    tempDirectory,
    `seed-${process.pid}-${Date.now()}.sql`,
  );

  mkdirSync(tempDirectory, { recursive: true });
  writeFileSync(tempFile, sql, { mode: 0o600 });

  const wranglerArgs = [
    'wrangler',
    'd1',
    'execute',
    databaseName,
    options.target === 'remote' ? '--remote' : '--local',
    `--file=${tempFile}`,
    '--config',
    'wrangler.toml',
  ];

  if (options.target === 'remote') {
    wranglerArgs.push('--yes');
  }

  const pnpmCommand = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  let result: ReturnType<typeof spawnSync>;

  try {
    result = spawnSync(pnpmCommand, wranglerArgs, {
      cwd: repoRoot,
      env: process.env,
      stdio: 'inherit',
    });
  } finally {
    rmSync(tempFile, { force: true });
  }

  if (result.error) {
    fail(`could not run pnpm: ${result.error.message}`);
  }

  if (result.status !== 0) {
    fail(
      `wrangler exited with code ${result.status ?? 'unknown'}. The database may be partially seeded; rerun the seed to reset it.`,
    );
  }

  let previewPath: string;
  try {
    previewPath = writePreview(repoRoot);
  } catch (error) {
    fail(
      `database seeded, but the development preview could not be written: ${
        error instanceof Error ? error.message : 'unknown error'
      }`,
    );
  }

  console.log(`Seeded ${options.target} D1 database "${databaseName}".`);
  console.log(
    `  accounts: ${ACCOUNTS.length} (1 admin, ${ACCOUNTS.length - 1} members)`,
  );
  console.log(`  channels: ${CHANNELS.length}`);
  console.log(`  server_keys: ${ACCOUNTS.length} (key version ${KEY_VERSION})`);
  console.log(
    `Development preview: ${path.relative(repoRoot, previewPath)} (git-ignored, dev server only)`,
  );
  console.log('All key material is random placeholder data, not real crypto.');
}

main();
