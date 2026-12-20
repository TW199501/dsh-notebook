/**
 * Registration contract of the built browser bundle.
 *
 * Evaluates lib/client.js in a VM with a React stub and a tiny DOM, then calls
 * the exported plugin's apply() with a mocked Cordis context. This proves the
 * loader wrapper, the external React requests, the locale registration, both
 * slot registrations, the contents settings and the storage seed without a
 * browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const here = import.meta.dirname;
const root = path.resolve(here, '..');
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const problems = [];
const check = (condition, message) => {
  if (!condition) problems.push(message);
};

const storage = new Map();
const styleNodes = [];
const makeElement = () => ({
  style: {},
  attributes: {},
  classList: { add() {}, remove() {} },
  setAttribute(name, value) {
    this.attributes[name] = value;
  },
  appendChild() {},
  remove() {},
  addEventListener() {},
  removeEventListener() {},
});
const document = {
  documentElement: { style: {}, lang: 'zh-TW' },
  head: { appendChild(node) { styleNodes.push(node); } },
  body: { style: {}, appendChild() {} },
  createElement: makeElement,
  createElementNS: makeElement,
  createTextNode: () => ({}),
  createDocumentFragment: makeElement,
  querySelector: () => null,
  contains: () => false,
  activeElement: null,
  addEventListener() {},
  removeEventListener() {},
};
const window = {
  __ModuleLoader__: { load(definition) { window.definition = definition; } },
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
  },
  addEventListener() {},
  removeEventListener() {},
};
const noop = () => {};
const reactBase = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  createContext: () => ({ Provider: 'provider', Consumer: 'consumer' }),
  forwardRef: (render) => render,
  memo: (component) => component,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, noop],
  useEffect: noop,
  useLayoutEffect: noop,
  useRef: (initial) => ({ current: initial === undefined ? null : initial }),
  useMemo: (factory) => factory(),
  useCallback: (callback) => callback,
  useContext: () => ({}),
  useReducer: (reducer, initial) => [initial, noop],
  useImperativeHandle: noop,
  useId: () => 'id',
  useSyncExternalStore: () => null,
  useDeferredValue: (value) => value,
  Fragment: 'Fragment',
  Component: class {},
  PureComponent: class {},
  createRef: () => ({ current: null }),
  Suspense: 'Suspense',
  StrictMode: 'StrictMode',
  lazy: (factory) => factory,
  cloneElement: (element) => element,
  isValidElement: () => false,
  startTransition: noop,
  Children: { map: noop, forEach: noop },
};
const React = new Proxy(reactBase, {
  get: (target, key) => (key in target ? target[key] : noop),
});
const jsxRuntime = { jsx: reactBase.createElement, jsxs: reactBase.createElement, Fragment: 'Fragment' };
const sandbox = {
  window,
  document,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  AbortController,
  TextEncoder,
  URL,
  Blob: class Blob {},
  navigator: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    vendor: 'Google Inc.',
    platform: 'MacIntel',
    language: 'en-US',
    languages: ['en-US'],
    clipboard: { writeText: async () => {} },
  },
  process: { env: { NODE_ENV: 'production' } },
  requestAnimationFrame: (callback) => setTimeout(callback, 0),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
};

vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' });
const definition = window.definition;
check(definition !== undefined, 'the bundle did not call window.__ModuleLoader__.load');
check(definition?.id === manifest.name, `loader id ${JSON.stringify(definition?.id)} does not match the package name`);
check(typeof definition?.factory === 'function', 'the loader definition has no factory');

const unexpected = new Set();
const plugin = definition.factory((request) => {
  if (request === 'react') return React;
  if (request === 'react/jsx-runtime') return jsxRuntime;
  if (request === 'react-dom' || request === 'react-dom/client') {
    return { createPortal: (child) => child, flushSync: (callback) => callback() };
  }
  unexpected.add(request);
  throw new Error(`unexpected external module: ${request}`);
});
check(unexpected.size === 0, `unexpected external modules: ${[...unexpected].join(', ')}`);
check(Array.isArray(plugin.inject), 'the plugin must declare its services');
for (const service of ['slots', 'locale', 'connection']) {
  check(plugin.inject?.includes(service), `the plugin does not inject the ${service} service`);
}

const dictionaries = new Map();
const registrations = [];
const cleanups = [];
const notebookFiles = new Map();
const notebookFolders = new Set();
let notebookVersion = 0;
const fakeRpc = {
  async call(channel, endpoint, call) {
    if (channel !== '/api' || endpoint !== 'notebook') throw new Error(`unexpected RPC target ${channel}/${endpoint}`);
    const payload = call.payload;
    const operation = call.endpoint;
    const now = Date.now();
    if (operation === 'tree') {
      return {
        ok: true,
        value: {
          folders: Array.from(notebookFolders).map((folder) => ({ path: folder })),
          notes: Array.from(notebookFiles.entries()).map(([notePath, file]) => ({
            path: notePath,
            folder: notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : null,
            title: notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/i, ''),
            updatedAt: file.updatedAt,
            bytes: new TextEncoder().encode(file.content).length,
          })),
        },
      };
    }
    if (operation === 'note.create') {
      const folder = payload.folder === null ? '' : payload.folder;
      const base = String(payload.title || 'Untitled');
      let name = `${base}.md`;
      let index = 2;
      while (notebookFiles.has(folder === '' ? name : `${folder}/${name}`)) {
        name = `${base} (${index}).md`;
        index += 1;
      }
      const notePath = folder === '' ? name : `${folder}/${name}`;
      notebookVersion += 1;
      notebookFiles.set(notePath, { content: '', version: `v${notebookVersion}`, updatedAt: now });
      return { ok: true, value: { path: notePath, updatedAt: now, version: `v${notebookVersion}` } };
    }
    if (operation === 'note.write') {
      const file = notebookFiles.get(payload.path);
      if (!file) return { ok: false, error: { code: 'notebook/not-found', message: 'missing', details: {} } };
      if (payload.baseVersion !== undefined && payload.baseVersion !== file.version) {
        return { ok: false, error: { code: 'notebook/conflict', message: 'conflict', details: { path: payload.path, content: file.content, version: file.version } } };
      }
      notebookVersion += 1;
      file.content = payload.content;
      file.version = `v${notebookVersion}`;
      file.updatedAt = now;
      return { ok: true, value: { path: payload.path, updatedAt: now, version: file.version } };
    }
    if (operation === 'note.read') {
      const file = notebookFiles.get(payload.path);
      if (!file) return { ok: false, error: { code: 'notebook/not-found', message: 'missing', details: {} } };
      return { ok: true, value: { path: payload.path, content: file.content, updatedAt: file.updatedAt, version: file.version } };
    }
    if (operation === 'folder.create') {
      const parent = payload.parent === null ? '' : payload.parent;
      const name = String(payload.name || 'New folder');
      const folderPath = parent === '' ? name : `${parent}/${name}`;
      notebookFolders.add(folderPath);
      return { ok: true, value: { path: folderPath } };
    }
    return { ok: false, error: { code: 'notebook/not-found', message: `fake RPC has no ${operation}`, details: {} } };
  },
};
const ctx = {
  get(name) {
    return name === 'connection' ? { rpc: fakeRpc } : undefined;
  },
  effect(callback) {
    const cleanup = callback();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
    return () => {};
  },
  on() {
    return () => {};
  },
  locale: {
    register(namespace, dicts) {
      dictionaries.set(namespace, dicts);
      return () => {};
    },
    bind(namespace) {
      return (key) => `${namespace}.${key}`;
    },
  },
  theme: {
    getTheme: () => ({ active: { colorScheme: 'light' } }),
  },
  slots: {
    inject(_key, callback) {
      return callback();
    },
    register(options, component) {
      registrations.push({ options, component });
      return () => {};
    },
  },
};

try {
  plugin.apply(ctx);
} catch (error) {
  problems.push(`apply() threw: ${error && error.message ? error.message : error}`);
}

check(dictionaries.has('notebook'), 'the notebook locale namespace was not registered');
const dicts = dictionaries.get('notebook') ?? {};
for (const locale of ['en', 'zh', 'zh-TW']) {
  check(typeof dicts[locale]?.panel === 'string' && dicts[locale].panel !== '', `locale ${locale} has no panel label`);
  check(typeof dicts[locale]?.settingsLineWidthAuto === 'string', `locale ${locale} has no auto line-width label`);
  check(typeof dicts[locale]?.settingsStartUpdate === 'string', `locale ${locale} has no TipTap update button label`);
  check(typeof dicts[locale]?.settingsGuideFields === 'string', `locale ${locale} has no setup-guide labels`);
  check(typeof dicts[locale]?.downloadSaved === 'string', `locale ${locale} has no download toast label`);
}
check(registrations.length === 2, `expected 2 slot registrations, got ${registrations.length}`);
const main = registrations.find((entry) => entry.options.name === 'main');
const sidebar = registrations.find((entry) => entry.options.name === 'sidebar.panellist');
check(main?.options.key === 'notebook', 'the main slot is not registered under the notebook key');
check(typeof main?.component === 'function', 'the main slot has no page component');
check(sidebar?.options.id === 'notebook', 'the sidebar entry id is not notebook');
check(sidebar?.options.order === 30, 'the sidebar entry is not at order 30');
check(typeof sidebar?.options.label === 'function' && sidebar.options.label() !== '', 'the sidebar entry has no localized label');
const injected = typeof main?.options.inject === 'function' ? main.options.inject() : {};
const store = injected.notebook;
check(store !== undefined && typeof store.getSnapshot === 'function', 'the main slot does not inject the notebook store');
if (store !== undefined) {
  const waitFor = async (predicate, timeout = 2000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('timed out waiting for the notebook store');
  };
  await waitFor(() => store.getSnapshot().loading === false && store.getSnapshot().notes.length === 1);
  const seeded = store.getSnapshot();
  check(seeded.notes.length === 1, 'the first-run remote seed did not create exactly one note');
  check(seeded.notesSettings?.lineWidthMode === 'auto', 'the default editor line width mode should be auto');
  check(seeded.notesSettings?.lineWidth === 780, 'the default custom line width fallback should be 780');
  check(notebookFiles.size === 1, 'the first-run seed did not reach the remote file layer');
  check(seeded.treeCollapsed === false, 'the notebook contents should start expanded');
  check(seeded.treeWidth === 272, `the default contents width is ${seeded.treeWidth}, expected 272`);

  const noteId = seeded.notes[0].id;
  store.updateNoteContent(noteId, '# edited');
  const saved = await store.flush();
  check(saved === true, 'flush() did not save the note');
  check(notebookFiles.get(noteId)?.content === '# edited', 'the edited note was not written to the remote layer');

  store.setTreeCollapsed(true);
  store.setTreeWidth(340);
  check(store.getSnapshot().treeCollapsed === true, 'setTreeCollapsed did not update the snapshot');
  check(store.getSnapshot().treeWidth === 340, 'setTreeWidth did not update the snapshot');
  await new Promise((resolve) => setTimeout(resolve, 300));
  try {
    const savedUi = JSON.parse(storage.get('dsh.notebook.ui.v1'));
    check(savedUi.treeCollapsed === true, 'the collapsed contents state was not persisted');
    check(savedUi.treeWidth === 340, 'the contents width was not persisted');
  } catch (error) {
    problems.push(`the persisted UI settings are not JSON: ${error.message}`);
  }
  check(!storage.has('dsh.notebook.v1'), 'the old localStorage note store should not be written');
  store.setTreeCollapsed(false);
  store.setTreeWidth(272);
}

for (const cleanup of cleanups.reverse()) {
  try {
    cleanup();
  } catch (error) {
    problems.push(`a cleanup threw: ${error && error.message ? error.message : error}`);
  }
}

if (problems.length > 0) {
  console.error(`check-client: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log('check-client: ok (loader, externals, services, slots, seed, contents settings)');
