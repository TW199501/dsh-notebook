/**
 * Registration contract of the built browser bundle.
 *
 * Evaluates lib/client.js in a VM with a React stub and a tiny DOM, then calls
 * the exported plugin's apply() with a mocked Cordis context. This proves the
 * loader wrapper, the external React requests, the locale registration, both
 * slot registrations, the editor stylesheet injection and the storage seed
 * without a browser.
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
for (const service of ['slots', 'locale', 'theme']) {
  check(plugin.inject?.includes(service), `the plugin does not inject the ${service} service`);
}

const dictionaries = new Map();
const registrations = [];
const cleanups = [];
const ctx = {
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
}
check(registrations.length === 2, `expected 2 slot registrations, got ${registrations.length}`);
const main = registrations.find((entry) => entry.options.name === 'main');
const sidebar = registrations.find((entry) => entry.options.name === 'sidebar.panellist');
check(main?.options.key === 'notebook', 'the main slot is not registered under the notebook key');
check(typeof main?.component === 'function', 'the main slot has no page component');
check(sidebar?.options.id === 'notebook', 'the sidebar entry id is not notebook');
check(sidebar?.options.order === 30, 'the sidebar entry is not at order 30');
check(typeof sidebar?.options.label === 'function' && sidebar.options.label() !== '', 'the sidebar entry has no localized label');
check(
  styleNodes.some((node) => typeof node.textContent === 'string' && node.textContent.length > 15000),
  'the md-editor stylesheet was not injected',
);
const stored = storage.get('dsh.notebook.v1');
check(typeof stored === 'string', 'the first-run notebook seed was not written');
if (typeof stored === 'string') {
  try {
    const data = JSON.parse(stored);
    check(Array.isArray(data.notes) && data.notes.length === 1, 'the seed does not contain exactly one welcome note');
    check(data.notes?.[0]?.folderId === null, 'the welcome note should live at the notebook root');
  } catch (error) {
    problems.push(`the stored notebook seed is not JSON: ${error.message}`);
  }
}
const injected = typeof main?.options.inject === 'function' ? main.options.inject() : {};
const store = injected.notebook;
check(store !== undefined && typeof store.getSnapshot === 'function', 'the main slot does not inject the notebook store');
if (store !== undefined) {
  const snapshot = store.getSnapshot();
  check(snapshot.treeCollapsed === false, 'the notebook contents should start expanded');
  check(snapshot.treeWidth === 272, `the default contents width is ${snapshot.treeWidth}, expected 272`);
  store.setTreeCollapsed(true);
  store.setTreeWidth(340);
  check(store.getSnapshot().treeCollapsed === true, 'setTreeCollapsed did not update the snapshot');
  check(store.getSnapshot().treeWidth === 340, 'setTreeWidth did not update the snapshot');
  store.flush();
  try {
    const saved = JSON.parse(storage.get('dsh.notebook.v1'));
    check(saved.ui.treeCollapsed === true, 'the collapsed contents state was not persisted');
    check(saved.ui.treeWidth === 340, 'the contents width was not persisted');
  } catch (error) {
    problems.push(`the persisted notebook settings are not JSON: ${error.message}`);
  }
  store.setTreeCollapsed(false);
  store.setTreeWidth(272);
  store.flush();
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
console.log('check-client: ok (loader, externals, services, slots, styles, seed, contents settings)');
