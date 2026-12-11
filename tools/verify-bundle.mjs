/**
 * Static invariants for the bundle a user installs: manifest exports, loader
 * registration, patch row, locale metadata, icon bytes and the built client.
 *
 * Dependency-free so CI can run it before any install step.
 */
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const root = path.resolve(here, '..');
const problems = [];
const fail = (message) => problems.push(message);
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));

const manifest = JSON.parse(read('package.json'));
if (manifest.name !== 'dsh-notebook') fail(`package name is ${JSON.stringify(manifest.name)}, expected "dsh-notebook"`);
if (manifest.type !== 'module') fail('package.json must declare "type": "module"');
if (manifest.license !== 'MIT') fail('package.json must declare the MIT license');
if (manifest.exports?.['.'] !== './index.js') fail('exports "." must be ./index.js');
if (manifest.exports?.['./client'] !== './lib/client.js') fail('exports "./client" must be ./lib/client.js');
if (manifest.exports?.['./icon'] !== './icon.svg') fail('exports "./icon" must be ./icon.svg');

for (const required of ['index.js', 'lib', 'cordis.patch.yml', 'locale/*.json', 'icon.svg']) {
  if (!(manifest.files ?? []).includes(required)) fail(`package.json files is missing ${required}`);
}
if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must be ./cordis.patch.yml');
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be "web"');
if (manifest.dsh?.client?.immediately !== true) fail('dsh.client.immediately must be true');

if (!exists('index.js')) fail('index.js is missing');
if (!exists('cordis.patch.yml')) fail('cordis.patch.yml is missing');
const patch = exists('cordis.patch.yml') ? read('cordis.patch.yml') : '';
if (!/^\s*-\s*insert:/m.test(patch)) fail('cordis.patch.yml must insert the plugin row');
if (!patch.includes("id: notebook")) fail('cordis.patch.yml must declare the notebook row id');
if (!patch.includes(`name: '${manifest.name}'`)) fail(`cordis.patch.yml must insert ${manifest.name}`);

const locales = ['en', 'zh', 'zh-TW'];
const metaShapes = new Map();
for (const locale of locales) {
  const file = `locale/${locale}.json`;
  if (!exists(file)) {
    fail(`${file} is missing`);
    continue;
  }
  let data;
  try {
    data = JSON.parse(read(file));
  } catch (error) {
    fail(`${file} is not valid JSON: ${error.message}`);
    continue;
  }
  const meta = data.meta ?? {};
  for (const key of ['title', 'description']) {
    if (typeof meta[key] !== 'string' || meta[key].trim() === '') fail(`${file} meta.${key} must be a non-empty string`);
  }
  if (typeof meta.description === 'string' && meta.description.length > 2000) {
    fail(`${file} meta.description is too long for the plugin detail page`);
  }
  metaShapes.set(locale, Object.keys(meta).sort().join(','));
}
const shapes = new Set(metaShapes.values());
if (shapes.size > 1) fail(`locale meta shapes differ: ${[...shapes].join(' / ')}`);

const iconFile = path.join(root, 'icon.svg');
if (!fs.existsSync(iconFile)) {
  fail('icon.svg is missing');
} else {
  const icon = fs.readFileSync(iconFile, 'utf8');
  const size = Buffer.byteLength(icon);
  if (size > 256 * 1024) fail(`icon.svg is ${size} bytes, above the 256 KiB plugin limit`);
  if (!icon.trimStart().startsWith('<svg')) fail('icon.svg must start with an <svg> element');
  if (!icon.includes('viewBox')) fail('icon.svg must declare a viewBox');
  if (/<script/i.test(icon)) fail('icon.svg must not contain scripts');
  if (/\son[a-z]+=/i.test(icon)) fail('icon.svg must not contain event handlers');
}

const clientFile = path.join(root, 'lib', 'client.js');
if (!fs.existsSync(clientFile)) {
  fail('lib/client.js is missing; run `node build.mjs`');
} else {
  const client = fs.readFileSync(clientFile, 'utf8');
  const size = Buffer.byteLength(client);
  if (size > 8 * 1024 * 1024) fail(`lib/client.js is ${size} bytes, above the 8 MiB bundle budget`);
  if (!client.includes('window.__ModuleLoader__.load')) fail('lib/client.js must register through window.__ModuleLoader__.load');
  if (!client.includes(JSON.stringify(manifest.name))) fail(`lib/client.js must register the id ${JSON.stringify(manifest.name)}`);
  if (!client.includes('factory(require)')) fail('lib/client.js must export a module-loader factory');
  if (!/require\("react\/jsx-runtime"\)/.test(client)) fail('lib/client.js must require react/jsx-runtime instead of bundling React');
  if (!/require\("react"\)/.test(client)) fail('lib/client.js must require React from the page module table');
  if (/sourceMappingURL=/.test(client)) fail('lib/client.js must not reference a source map that is not shipped');
  if (!client.trimEnd().endsWith('});')) fail('lib/client.js must end with the loader registration');
}

if (!exists('src/notebook.js')) fail('src/notebook.js is missing; lib/client.js has no source');
if (!exists('build.mjs')) fail('build.mjs is missing');

if (problems.length > 0) {
  console.error(`verify-bundle: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`verify-bundle: ok (${manifest.name}@${manifest.version}, ${(Buffer.byteLength(read('lib/client.js')) / 1024 / 1024).toFixed(2)} MiB client)`);
