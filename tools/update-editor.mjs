/**
 * Report or pin the latest md-editor-rt release.
 *
 *   node tools/update-editor.mjs            # compare the pinned version
 *   node tools/update-editor.mjs --check    # exit 1 when a newer release exists
 *   node tools/update-editor.mjs --write    # pin the latest exact version
 *
 * The scheduled `update-editor` workflow runs `--write`, rebuilds the bundle,
 * runs the checks and opens a pull request to `dev` when the version moved.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const here = import.meta.dirname;
const root = path.resolve(here, '..');
const manifestPath = path.join(root, 'package.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const args = new Set(process.argv.slice(2));
const pinned = manifest.devDependencies?.['md-editor-rt'];

if (typeof pinned !== 'string') {
  console.error('update-editor: package.json has no md-editor-rt devDependency');
  process.exit(1);
}

let latest;
try {
  const response = await fetch('https://registry.npmjs.org/md-editor-rt/latest', {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`registry answered ${response.status}`);
  const data = await response.json();
  latest = typeof data.version === 'string' ? data.version : undefined;
} catch (error) {
  console.error(`update-editor: cannot read the npm registry: ${error.message}`);
  process.exit(1);
}
if (typeof latest !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(latest)) {
  console.error(`update-editor: unexpected latest version ${JSON.stringify(latest)}`);
  process.exit(1);
}

console.log(`md-editor-rt: pinned ${pinned}; latest ${latest}`);
if (pinned === latest) {
  console.log('update-editor: up to date');
  process.exit(0);
}

if (args.has('--check')) {
  console.error(`update-editor: a newer md-editor-rt is available (${latest})`);
  process.exit(1);
}

if (!args.has('--write')) {
  console.log('update-editor: report only; pass --write to pin the latest version');
  process.exit(0);
}

manifest.devDependencies['md-editor-rt'] = latest;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`update-editor: pinned md-editor-rt ${latest}`);
console.log('update-editor: next');
console.log('  pnpm install');
console.log('  node build.mjs');
console.log('  pnpm run check');
console.log('  Review EDITOR_TOOLBARS and the zh-TW overlay in src/notebook.js, bump the plugin version, then open a PR to dev.');
console.log('  Release notes: https://github.com/imzbf/md-editor-rt/releases');
