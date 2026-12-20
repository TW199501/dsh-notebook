/**
 * Headless interaction smoke test for the Settings dialog.
 * Renders lib/client.js with real React + happy-dom, opens Settings with the
 * real gear button, clicks a field ? to jump into the guide, switches line
 * width to custom and back, checks the TipTap update and confirms the
 * workflow trigger. Network, gh and filesystem are faked.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Window } from 'happy-dom';

const win = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Text', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'DOMParser', 'MutationObserver', 'localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, key, { value: win[key], configurable: true, writable: true });
}
let scrolledId = null;
win.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
  scrolledId = this.id;
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const consoleError = console.error;
console.error = (...args) => {
  if (args.some((arg) => typeof arg === 'string' && arg.includes('not wrapped in act'))) return;
  consoleError(...args);
};
const React = await import('react');
const ReactDOM = await import('react-dom');
const ReactDOMClient = await import('react-dom/client');

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
let definition = null;
win.__ModuleLoader__ = { load(d) { definition = d; } };
vm.runInThisContext(source, { filename: 'lib/client.js' });
assert.ok(definition && typeof definition.factory === 'function', 'loader definition missing');

const dictionaries = {};
const registrations = [];
const cleanups = [];
let dict = {};
const t = (key, vars = {}) => {
  let value = dict[key] ?? key;
  for (const [name, item] of Object.entries(vars)) value = value.replaceAll('{' + name + '}', String(item));
  return value;
};
let updateStatus = 'idle';
let revealCalled = false;
const updateResult = (state) => ({
  state,
  auth: 'gh',
  runId: 321,
  url: 'https://example.test/run/321',
  currentVersion: '3.35.2',
  targetVersion: '3.35.3',
});
const files = new Map();
let version = 0;
let settings = {
  local: { dir: '/tmp/notebook-smoke' },
  sync: {
    provider: 'off',
    google: { folderId: '', mode: 'oauth', clientId: '' },
    github: { owner: '', repo: '', branch: 'main', path: '', allowPublic: false },
    webdav: { baseUrl: '', path: 'notebook', username: '' },
    s3: { endpoint: '', region: '', bucket: '', prefix: 'notebook', accessKeyId: '' },
  },
  search: { mode: 'auto', maxResults: 50, indexDir: '.index' },
  notes: { defaultMode: 'wysiwyg', fontSize: 15, lineWidth: 780, lineWidthMode: 'auto', autosaveMs: 800, sort: 'updated-desc', template: '', aiModel: null },
  secrets: { github: false, google: false, webdav: false, s3: false },
  configDir: '/tmp/notebook-smoke',
  defaultDir: '/tmp/notebook-smoke',
  loadError: null,
};
const ok = (value) => ({ ok: true, value });
const rpc = {
  async call(channel, endpoint, call) {
    const p = call.payload || {};
    const op = call.endpoint;
    if (op === 'settings.read') return ok(JSON.parse(JSON.stringify(settings)));
    if (op === 'settings.write') {
      settings = { ...settings, ...JSON.parse(JSON.stringify(p)) };
      return ok(JSON.parse(JSON.stringify(settings)));
    }
    if (op === 'editor.status') return ok({ version: '1.5.0', tiptap: '3.35.2', latestTiptap: null, updateAvailable: null, checkedAt: null });
    if (op === 'editor.updateStatus') return ok(updateStatus === 'idle' ? { state: 'idle' } : updateResult(updateStatus));
    if (op === 'editor.startUpdate') {
      updateStatus = 'queued';
      return ok(updateResult('queued'));
    }
    if (op === 'editor.checkUpdate') return ok({ current: '3.35.2', latest: '3.35.3', updateAvailable: true, checkedAt: Date.now(), error: null });
    if (op === 'ai.catalog') return ok({ groups: [], failures: [], default: null });
    if (op === 'index.status') return ok({ notes: 0, mode: 'ripgrep', builtAt: null });
    if (op === 'dir.validate') return ok({ ok: true, exists: true, writable: true, path: p.dir });
    if (op === 'tree') {
      return ok({
        folders: [],
        notes: Array.from(files.entries()).map(([notePath, file]) => ({
          path: notePath,
          folder: null,
          title: notePath.replace(/\.md$/i, ''),
          updatedAt: file.updatedAt,
          bytes: new TextEncoder().encode(file.content).length,
        })),
      });
    }
    if (op === 'note.create') {
      const path = p.title + '.md';
      files.set(path, { content: '', version: 'v1', updatedAt: Date.now() });
      return ok({ path, version: 'v1', updatedAt: Date.now() });
    }
    if (op === 'note.write') {
      const f = files.get(p.path);
      if (f) {
        f.content = p.content;
        f.version = 'v' + ++version;
        f.updatedAt = Date.now();
      }
      return ok({ version: 'v' + version, updatedAt: Date.now() });
    }
    if (op === 'note.read') {
      const f = files.get(p.path);
      return f ? ok({ path: p.path, content: f.content, updatedAt: f.updatedAt, version: f.version }) : { ok: false, error: { code: 'notebook/not-found', message: 'missing' } };
    }
    if (op === 'folder.create') return ok({ path: p.name });
    if (op === 'note.download') return ok({ path: '/tmp/Downloads/下載測試.md' });
    if (op === 'note.revealDownload') {
      revealCalled = true;
      return ok({ ok: true });
    }
    return { ok: false, error: { code: 'notebook/not-found', message: 'unhandled ' + op } };
  },
};
const fakeCtx = {
  get(name) {
    return name === 'connection' ? { rpc } : undefined;
  },
  effect(cb) {
    const cleanup = cb();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
    return () => {};
  },
  on() {
    return () => {};
  },
  locale: {
    register(ns, d) {
      dict = d['zh-TW'];
      dictionaries[ns] = d;
      return () => {};
    },
    bind() {
      return t;
    },
  },
  theme: { getTheme: () => ({ active: { colorScheme: 'light' } }) },
  slots: {
    inject(_key, cb) {
      return cb();
    },
    register(options, component) {
      registrations.push({ options, component });
      return () => {};
    },
  },
};
const plugin = definition.factory((id) => {
  if (id === 'react') return React;
  if (id === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment };
  if (id === 'react-dom') return ReactDOM;
  if (id === 'react-dom/client') return ReactDOMClient;
  throw new Error('unexpected external ' + id);
});
plugin.apply(fakeCtx);
const main = registrations.find((r) => r.options.name === 'main');
const store = main.options.inject().notebook;
await new Promise((r) => setTimeout(r, 300));
store.selectFolder(null);

const container = document.createElement('div');
document.body.appendChild(container);
const root = ReactDOMClient.createRoot(container);
root.render(React.createElement(main.component, { t, notebook: store }));
await new Promise((r) => setTimeout(r, 100));
const click = (el) => el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
const buttonByText = (text) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === text);
const buttonByLabel = (label) => Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === label);
const dialogText = () => document.querySelector('[role="dialog"]')?.textContent || '';
const gear = buttonByLabel(t('settingsOpen'));
assert.ok(gear, 'the settings gear button was not rendered');
click(gear);
await new Promise((r) => setTimeout(r, 180));
assert.ok(dialogText().includes(t('settingsTitle')), 'the settings dialog did not open');

// Field ? performs a one-click jump to the exact field row in the guide.
click(buttonByText(t('settingsTabGithub')));
await new Promise((r) => setTimeout(r, 180));
const repoHelp = buttonByLabel(t('settingsGuideFieldHelp', { field: t('settingsRepo') }));
assert.ok(repoHelp, 'the GitHub repo field has no ? guide button');
click(repoHelp);
await new Promise((r) => setTimeout(r, 180));
assert.ok(document.querySelector('#dsh-nb-help-github'), 'did not navigate to the Settings guide tab');
assert.equal(document.querySelector('#dsh-nb-help-github').open, true, 'the GitHub guide did not open');
assert.equal(scrolledId, 'dsh-nb-help-github-repo', '? did not scroll to the GitHub repo field row');
assert.equal(document.querySelectorAll('details.dsh-nb-guideSection').length, 5, 'expected five collapsible storage guides');
assert.ok(dialogText().includes('欄位填寫範例') && dialogText().includes('常見錯誤'), 'guide is missing section headings');
assert.ok(dialogText().includes('Developer settings') && dialogText().includes('Contents: Read and write'), 'GitHub steps are not detailed');
assert.ok(dialogText().includes('Authorized redirect URIs') && dialogText().includes('https://developers.google.com/oauthplayground'), 'Google OAuth steps are not detailed');
assert.ok(dialogText().includes('https://dav.jianguoyun.com/dav/') && dialogText().includes('r2.cloudflarestorage.com'), 'WebDAV/S3 examples are missing');

// Line width: auto by default → custom shows the number field → auto hides it.
click(buttonByText(t('settingsTabNotes')));
await new Promise((r) => setTimeout(r, 160));
const panel = document.querySelector('#dsh-nb-settings-panel');
let lineSelect = Array.from(panel.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.value === 'auto'));
assert.equal(lineSelect?.value, 'auto', 'line width should start in auto mode');
assert.deepEqual(Array.from(lineSelect.options).map((o) => o.textContent), ['自動（auto）', '自訂 px']);
assert.ok(!Array.from(panel.querySelectorAll('input[type="number"]')).some((input) => input.value === '780'), 'auto mode should not show a fixed 780 input');
lineSelect.value = 'custom';
lineSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
assert.ok(Array.from(panel.querySelectorAll('input[type="number"]')).some((input) => input.value === '780'), 'custom mode did not reveal the 780px input');
lineSelect = Array.from(panel.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.value === 'auto'));
lineSelect.value = 'auto';
lineSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
await new Promise((r) => setTimeout(r, 100));
assert.ok(!Array.from(panel.querySelectorAll('input[type="number"]')).some((input) => input.value === '780'), 'switching back to auto did not hide the px input');

// TipTap update: check → button enabled → confirmation shows versions → trigger → status/link.
click(buttonByText(t('settingsCheckUpdate')));
await new Promise((r) => setTimeout(r, 150));
assert.ok(buttonByText(t('settingsStartUpdate')) && !buttonByText(t('settingsStartUpdate')).disabled, 'the update button should enable when an update exists');
click(buttonByText(t('settingsStartUpdate')));
await new Promise((r) => setTimeout(r, 100));
assert.ok(dialogText().includes(t('settingsUpdateConfirmTitle')), 'the update confirmation did not appear');
assert.match(dialogText(), /3\.35\.2.*3\.35\.3/, 'the confirmation should show current → target versions');
assert.ok(dialogText().includes('不會直接發版'), 'the confirmation should explain that it only opens a PR');
click(buttonByText(t('settingsUpdateConfirmAction')));
await new Promise((r) => setTimeout(r, 150));
assert.ok(dialogText().includes(t('settingsUpdateQueued')), 'the queued status was not shown');
assert.ok(document.querySelector('a[href="https://example.test/run/321"]'), 'the workflow run link is missing');
updateStatus = 'success';
await new Promise((r) => setTimeout(r, 2800));
assert.ok(dialogText().includes(t('settingsUpdateSucceeded')), 'the success status was not shown after polling');
assert.equal(buttonByText(t('settingsStartUpdate')).disabled, true, 'the button should stay disabled after the same target succeeded');

// Download uses the host RPC (not an anchor download), shows the full path and
// offers a Finder/File Explorer button that calls the reveal RPC.
const closeButton = document.querySelector('button[aria-label="' + t('settingsClose') + '"]');
assert.ok(closeButton, 'settings close button missing');
click(closeButton);
await new Promise((r) => setTimeout(r, 160));
const firstNote = store.getSnapshot().notes[0];
assert.ok(firstNote, 'the seeded note disappeared');
await store.selectNote(firstNote.id);
await new Promise((r) => setTimeout(r, 250));
const downloadButton = document.querySelector('button[aria-label="' + t('download') + '"]');
assert.ok(downloadButton, 'the download button was not rendered');
click(downloadButton);
await new Promise((r) => setTimeout(r, 200));
assert.ok(document.body.textContent.includes('/tmp/Downloads/下載測試.md'), 'the download toast does not show the full path');
const revealButton = buttonByText(t('revealDownload'));
assert.ok(revealButton, 'the show-in-file-manager button is missing');
click(revealButton);
await new Promise((r) => setTimeout(r, 120));
assert.equal(revealCalled, true, 'the reveal RPC was not called');

await root.unmount();
for (const cleanup of cleanups.reverse()) {
  try {
    cleanup();
  } catch {
    /* cleanup is best effort */
  }
}
console.log('check-ui: ok (guide jump, line-width modes, update confirm/status/link, download toast)');
