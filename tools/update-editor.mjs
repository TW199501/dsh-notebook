/**
 * Report or pin the latest TipTap release.
 *
 *   node tools/update-editor.mjs            # compare the pinned version
 *   node tools/update-editor.mjs --check    # exit 1 when a newer release exists
 *   node tools/update-editor.mjs --write    # pin every @tiptap/* to the latest
 *
 * All @tiptap packages share one version and peer-depend on exact versions, so a
 * bump updates the whole @tiptap/* family together.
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
const pinned = manifest.devDependencies?.['@tiptap/react'];

if (typeof pinned !== 'string') {
  console.error('update-editor: package.json has no @tiptap/react devDependency');
  process.exit(1);
}

let latest;
try {
  const response = await fetch('https://registry.npmjs.org/@tiptap/react/latest', {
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

console.log(`TipTap: pinned ${pinned}; latest ${latest}`);
if (pinned === latest) {
  console.log('update-editor: up to date');
  process.exit(0);
}

if (args.has('--check')) {
  console.error(`update-editor: a newer TipTap is available (${latest})`);
  process.exit(1);
}

if (!args.has('--write')) {
  console.log('update-editor: report only; pass --write to pin the latest version');
  process.exit(0);
}

let updated = 0;
for (const name of Object.keys(manifest.devDependencies ?? {})) {
  if (name === '@tiptap/react' || name.startsWith('@tiptap/')) {
    manifest.devDependencies[name] = latest;
    updated += 1;
  }
}
if (updated === 0) {
  console.error('update-editor: no @tiptap packages were updated');
  process.exit(1);
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`update-editor: pinned ${updated} @tiptap packages to ${latest}`);
console.log('update-editor: next');
console.log('  pnpm install');
console.log('  node build.mjs');
console.log('  pnpm run check');
console.log('  Exercise the WYSIWYG toolbar and the Markdown source round-trip, bump the plugin version, then open a PR to dev.');
console.log('  Release notes: https://github.com/ueberdosis/tiptap/releases');
