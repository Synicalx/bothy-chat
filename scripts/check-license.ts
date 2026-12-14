// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const LICENSE_ID = 'PolyForm-Noncommercial-1.0.0';

const SKIPPED = new Set([
  'LICENSE',
  'pnpm-lock.yaml',
  'apps/api/worker-configuration.d.ts',
  'packages/shared/crypto/test-vectors/xwing-vector-1.json',
]);

function fail(message: string): never {
  console.error(`check-license: ${message}`);
  process.exit(1);
}

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter((file) => file.length > 0);

const missing: string[] = [];

for (const file of files) {
  if (SKIPPED.has(file) || file.endsWith('.png')) {
    continue;
  }

  const content = readFileSync(path.resolve(file), 'utf8');
  const base = path.basename(file);

  if (base === 'package.json') {
    if (!content.includes(`"license": "${LICENSE_ID}"`)) {
      missing.push(`${file}: missing package.json license field`);
    }
    continue;
  }

  if (file === 'README.md') {
    if (!content.includes(LICENSE_ID)) {
      missing.push(`${file}: missing license section`);
    }
    continue;
  }

  if (!content.slice(0, 500).includes(LICENSE_ID)) {
    missing.push(`${file}: missing license notice`);
  }
}

if (missing.length > 0) {
  for (const line of missing) {
    console.error(line);
  }
  fail(`${missing.length} tracked file(s) need the PolyForm notice`);
}

console.log(`check-license: ${files.length} tracked files checked`);
