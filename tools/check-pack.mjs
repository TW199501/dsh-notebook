/**
 * Assert the packaged file set: every runtime resource is packed, and the
 * build tooling, lockfile or CI metadata never leak into what users install.
 *
 * Uses `npm pack --dry-run --json`, the same npm-compatible packing rules a
 * git-installed dependency follows.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = import.meta.dirname;
const root = path.resolve(here, '..');

const REQUIRED = [
  'package.json',
  'index.js',
  'host/errors.js',
  'host/paths.js',
  'host/storage.js',
  'host/settings.js',
  'host/host.js',
  'host/downloads.js',
  'host/editor-update.js',
  'host/sync.js',
  'host/search.js',
  'host/providers/github.js',
  'host/providers/google.js',
  'host/providers/webdav.js',
  'host/providers/s3.js',
  'lib/client.js',
  'cordis.patch.yml',
  'icon.svg',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'locale/en.json',
  'locale/zh.json',
  'locale/zh-TW.json',
];

const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-notebook-pack-'));
let raw;
try {
  raw = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: cache },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} finally {
  fs.rmSync(cache, { recursive: true, force: true });
}
const packed = JSON.parse(raw.slice(raw.indexOf('[')));
const files = packed[0].files.map((entry) => entry.path);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const problems = [];
for (const file of REQUIRED) {
  if (!files.includes(file)) problems.push(`missing from the packed package: ${file}`);
}
for (const file of files) {
  if (file.startsWith('tools/') || file.startsWith('.github/') || file.startsWith('.git/') || file.startsWith('src/')) {
    problems.push(`tooling leaked into the packed package: ${file}`);
  }
  if (file === 'build.mjs' || file === 'pnpm-lock.yaml' || file.startsWith('node_modules/')) {
    problems.push(`build input leaked into the packed package: ${file}`);
  }
}
for (const entry of manifest.files ?? []) {
  if (entry.includes('*')) continue;
  if (files.includes(entry)) continue;
  if (files.some((file) => file.startsWith(entry + '/'))) continue;
  problems.push(`package.json files entry not packed: ${entry}`);
}

if (problems.length > 0) {
  console.error(`check-pack: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`check-pack: ok (${files.length} files, ${packed[0].size ?? 0} bytes)`);
for (const file of files) console.log(`  ${file}`);
