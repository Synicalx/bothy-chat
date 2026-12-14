// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  formatFindings,
  parseForbiddenTerms,
  scanTrackedFiles,
  SCAN_RULES,
  type Finding,
  type TrackedFile,
} from './check-repo.ts';

function file(path: string, content = ''): TrackedFile {
  return { path, content };
}

function rules(findings: readonly Finding[]): string[] {
  return findings.map((finding) => finding.rule);
}

function hasRule(findings: readonly Finding[], rule: string): boolean {
  return findings.some((finding) => finding.rule === rule);
}

describe('scanTrackedFiles', () => {
  it('passes a clean tree with placeholders and test fixtures', () => {
    const findings = scanTrackedFiles([
      file('.env.example', 'SETUP_TOKEN=\nKLIPY_API_KEY=\nVAPID_PRIVATE_KEY='),
      file(
        'wrangler.example.toml',
        'database_id = "REPLACE_WITH_D1_DATABASE_ID"\n' +
          'account_id = "REPLACE_WITH_CLOUDFLARE_ACCOUNT_ID"',
      ),
      file(
        'apps/api/test/helpers.ts',
        "export const TEST_SETUP_TOKEN = 'test-only-not-a-real-setup-token';",
      ),
      file(
        'apps/web/src/config.test.ts',
        "const VAPID_PRIVATE_KEY = 'iF2pY3ScztnfwGswROfBLm3cZBbumIQ6BAYbq1V9cDw';",
      ),
      file('packages/shared/crypto/test-vectors/xwing-vector-1.json', '{}'),
      file(
        'README.md',
        'Set SETUP_TOKEN=<your-token> and VAPID_PRIVATE_KEY=REPLACE_WITH_KEY.',
      ),
      file(
        'apps/api/worker-configuration.d.ts',
        '// Generated (hash: 5baf865a8647fcb44de968f9f894bbf9)',
      ),
      file('apps/web/src/App.tsx', 'export function App() { return null; }'),
    ]);

    assert.deepEqual(findings, []);
  });

  it('fails every tracked sensitive path', () => {
    const paths = [
      '.env',
      'apps/web/.env',
      '.env.local',
      '.env.production',
      '.dev.vars',
      'apps/api/.dev.vars',
      '.dev.vars.local',
      '.dev.vars.example',
      'wrangler.toml',
      'wrangler.json',
      'wrangler.jsonc',
      'certs/server.pem',
      'certs/server.key',
      'certs/server.p12',
    ];

    for (const path of paths) {
      const findings = scanTrackedFiles([file(path)]);
      assert.equal(
        hasRule(findings, SCAN_RULES.sensitivePath),
        true,
        `expected ${path} to be sensitive`,
      );
    }
  });

  it('allows committed example and placeholder templates', () => {
    const findings = scanTrackedFiles([
      file('.env.example'),
      file('wrangler.example.toml'),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.sensitivePath), false);
  });

  it('fails a private-key marker in any tracked file', () => {
    // Split the marker so this test file does not contain one itself.
    const begin = '-----BEGIN ';
    const end = 'PRIVATE KEY-----';

    const findings = scanTrackedFiles([
      file('notes.md', `${begin}OPENSSH ${end}\nabc\n`),
      file('src/key.ts', `${begin}RSA ${end}\nabc\n`),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.privateKey), true);
  });

  it('fails Cloudflare API token assignments with a value', () => {
    // Build the names from pieces so this test file has no token assignment.
    const cloudflareToken = 'CLOUDFLARE_API_TOKEN';
    const cfToken = 'CF_API_TOKEN';

    const findings = scanTrackedFiles([
      file('script.sh', `export ${cloudflareToken}=actual-token-value`),
      file('ci.yml', `${cfToken}: actualtokenvalue`),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.cloudflareApiToken), true);
  });

  it('fails every required secret assignment outside allowlisted files', () => {
    const assignments = [
      ['SETUP_TOKEN', 'setup-token-value'],
      ['TOTP_ENC_KEY', 'dGVzdC1vbmx5LXRvdHAtZW5jLWtleS0zMi1ieXRlcyE='],
      ['KLIPY_API_KEY', 'klipy-client-key-value'],
      ['VAPID_PRIVATE_KEY', 'iF2pY3ScztnfwGswROfBLm3cZBbumIQ6BAYbq1V9cDw'],
      [
        'VAPID_PUBLIC_KEY',
        'BHpz8JptRb3FsAYq92X0sxzkKGnCVi2K4rGlHgTCL49YdSTizBPehZg3WZre8KJlt5WrL1jO-KVD0oUDVZ0g678',
      ],
    ] as const;

    for (const [name, value] of assignments) {
      const findings = scanTrackedFiles([
        file('apps/api/src/config.ts', `const ${name} = '${value}';`),
      ]);
      assert.equal(
        hasRule(findings, SCAN_RULES.secretAssignment),
        true,
        `expected ${name} to be flagged`,
      );
    }
  });

  it('fails colon-style assignments in config files', () => {
    const findings = scanTrackedFiles([
      file('config.yml', 'SETUP_TOKEN: abc123\nVAPID_PRIVATE_KEY: abc123'),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.secretAssignment), true);
  });

  it('does not treat config messages, env references, or code as secrets', () => {
    const findings = scanTrackedFiles([
      file(
        'apps/api/src/config.ts',
        [
          "SETUP_TOKEN: 'SETUP_TOKEN must be a non-empty string',",
          'TOTP_ENC_KEY: requiredString,',
          "VAPID_PUBLIC_KEY: 'VAPID_PUBLIC_KEY must be base64url',",
          'KLIPY_API_KEY: process.env.KLIPY_API_KEY,',
          'VAPID_PRIVATE_KEY: z.string().optional(),',
        ].join('\n'),
      ),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.secretAssignment), false);
  });

  it('fails a Cloudflare account ID outside tests and placeholders', () => {
    const findings = scanTrackedFiles([
      file(
        'wrangler.generated.toml',
        'account_id = "0123456789abcdef0123456789abcdef"',
      ),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.cloudflareAccountId), true);
  });

  it('fails a real D1 database ID but allows placeholders', () => {
    const real = scanTrackedFiles([
      file(
        'apps/api/config.toml',
        'database_id = "12345678-1234-1234-1234-123456789abc"',
      ),
    ]);
    const placeholder = scanTrackedFiles([
      file('wrangler.example.toml', 'database_id = "REPLACE_WITH_D1_DATABASE_ID"'),
    ]);

    assert.equal(hasRule(real, SCAN_RULES.d1DatabaseId), true);
    assert.equal(hasRule(placeholder, SCAN_RULES.d1DatabaseId), false);
  });

  it('skips content rules for binary files but still checks the path', () => {
    const begin = '-----BEGIN ';
    const end = 'PRIVATE KEY-----';
    const findings = scanTrackedFiles([
      file('certs/server.key', `\u0000${begin}${end}\u0000`),
    ]);

    assert.equal(hasRule(findings, SCAN_RULES.sensitivePath), true);
    assert.equal(hasRule(findings, SCAN_RULES.privateKey), false);
  });

  it('matches optional forbidden terms case-insensitively', () => {
    const findings = scanTrackedFiles(
      [file('README.md', 'Welcome to Secret-Guild.')],
      { forbiddenTerms: ['secret-guild'] },
    );
    const clean = scanTrackedFiles([file('README.md', 'Welcome.')], {
      forbiddenTerms: ['secret-guild'],
    });

    assert.equal(hasRule(findings, SCAN_RULES.forbiddenTerm), true);
    assert.equal(hasRule(clean, SCAN_RULES.forbiddenTerm), false);
  });

  it('deduplicates findings by rule and path', () => {
    const findings = scanTrackedFiles([
      file(
        'apps/api/src/secrets.ts',
        'SETUP_TOKEN=one\nSETUP_TOKEN=two\nVAPID_PRIVATE_KEY=three',
      ),
    ]);

    assert.deepEqual(rules(findings), [SCAN_RULES.secretAssignment]);
  });
});

describe('formatFindings', () => {
  it('prints only the rule and path, never the secret value', () => {
    const secret = 'super-secret-token-value';
    const findings = scanTrackedFiles([
      file('apps/api/src/secrets.ts', `SETUP_TOKEN=${secret}`),
    ]);
    const output = formatFindings(findings);

    assert.match(output, /^secret_assignment: apps\/api\/src\/secrets\.ts$/m);
    assert.equal(output.includes(secret), false);
  });
});

describe('parseForbiddenTerms', () => {
  it('splits, trims, and deduplicates comma-separated terms', () => {
    assert.deepEqual(parseForbiddenTerms(' Alice , alice,example.com '), [
      'Alice',
      'example.com',
    ]);
    assert.deepEqual(parseForbiddenTerms(undefined), []);
    assert.deepEqual(parseForbiddenTerms(''), []);
  });
});
