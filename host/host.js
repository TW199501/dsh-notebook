/** RPC runtime for the `/notebook` channel: settings, storage and endpoint dispatch. */
import path from 'node:path';

import { NotebookError } from './errors.js';
import { normalizeRelative, assertNotePath } from './paths.js';
import { SettingsStore } from './settings.js';
import { NotebookStorage } from './storage.js';
import { SearchManager } from './search.js';
import { SyncManager } from './sync.js';

function asRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function rpcFailure(error) {
  if (error instanceof NotebookError) {
    return { ok: false, error: { code: error.code, message: error.message, details: error.details ?? {} } };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { code: 'notebook/io', message, details: {} } };
}

export class NotebookHost {
  /**
   * @param {{ dshHome: string, version: string }} options
   */
  constructor(options) {
    this.dshHome = options.dshHome;
    this.version = options.version;
    this.settings = new SettingsStore({ dshHome: options.dshHome, credentials: options.credentials });
    this.storage = null;
    this.sync = null;
    this.search = null;
    this.settingsReady = null;
    this.storageReady = null;
    this.root = path.join(options.dshHome, 'notebook', 'notes');
    this.rootListeners = new Set();
  }

  /**
   * Load settings and resolve the root directory without starting sync/search
   * or the index. Called eagerly at plugin activation so Host↔Host consumers
   * (e.g. dsh-learning-tutor) read the correct root before the first RPC.
   */
  async ensureRoot() {
    if (this.settingsReady === null) {
      this.settingsReady = this.settings
        .load()
        .then(() => {
          this.root = this.settings.getRoot();
          this.emitRootChange();
        })
        .catch((error) => {
          this.settingsReady = null;
          throw error;
        });
    }
    return this.settingsReady;
  }

  async ensureSettings() {
    await this.ensureRoot();
    if (this.sync === null) {
      this.sync = new SyncManager({ settings: this.settings, root: this.settings.getRoot() });
      this.search = new SearchManager({ settings: this.settings, root: this.settings.getRoot() });
      void this.search.startupRebuild();
    }
  }

  async openStorage() {
    const root = this.settings.getRoot();
    const storage = new NotebookStorage({ root });
    await storage.init();
    this.storage = storage;
    return storage;
  }

  async ensureStorage() {
    await this.ensureSettings();
    if (this.storage !== null) return this.storage;
    if (this.storageReady === null) {
      this.storageReady = this.openStorage().catch((error) => {
        this.storageReady = null;
        throw error;
      });
    }
    return this.storageReady;
  }

  async ping() {
    await this.ensureSettings();
    let storage = null;
    let storageError = null;
    try {
      storage = await this.ensureStorage();
    } catch (error) {
      storageError = error instanceof Error ? error.message : String(error);
    }
    return {
      pong: true,
      version: this.version,
      root: this.settings.getRoot(),
      storage: storage === null ? { ok: false, error: storageError } : { ok: true },
    };
  }

  async handle(endpoint, payload) {
    const body = asRecord(payload);
    try {
      switch (endpoint) {
        case 'ping':
          return { ok: true, value: await this.ping() };
        case 'settings.read':
          await this.ensureSettings();
          return { ok: true, value: await this.settings.read() };
        case 'settings.write': {
          await this.ensureSettings();
          const saved = await this.settings.write(body);
          // The root may have moved; open it before answering so the Client
          // knows whether the new storage is usable.
          this.storage = null;
          this.storageReady = null;
          await this.ensureStorage();
          this.sync?.setRoot(saved.local.dir);
          this.search?.setRoot(saved.local.dir);
          this.root = saved.local.dir;
          this.emitRootChange();
          return { ok: true, value: saved };
        }
        case 'settings.test':
          await this.ensureSettings();
          return { ok: true, value: await this.sync.test(body.provider) };
        case 'sync.status':
          await this.ensureSettings();
          return { ok: true, value: await this.sync.status() };
        case 'sync.now': {
          await this.ensureSettings();
          const report = await this.sync.now(body.direction || 'both');
          this.search?.setRoot(this.settings.getRoot());
          void this.search?.rebuild();
          return { ok: true, value: report };
        }
        case 'index.status':
          await this.ensureSettings();
          return { ok: true, value: await this.search.status() };
        case 'index.rebuild':
          await this.ensureSettings();
          return { ok: true, value: await this.search.rebuild() };
        case 'index.search': {
          await this.ensureSettings();
          const limit = body.limit ?? this.settings.state.search?.maxResults ?? 50;
          return { ok: true, value: await this.search.search(body.query, limit, body.offset ?? 0) };
        }
        case 'dir.validate':
          await this.ensureSettings();
          return { ok: true, value: await this.settings.dirValidate(body.dir) };
        default:
          break;
      }

      const storage = await this.ensureStorage();
      switch (endpoint) {
        case 'tree':
          return { ok: true, value: await storage.tree() };
        case 'note.read':
          return { ok: true, value: await storage.readNote(body.path) };
        case 'note.write': {
          const value = await storage.writeNote(body.path, body.content, body.baseVersion);
          this.sync?.noteChanged();
          this.search?.noteChanged(body.path);
          return { ok: true, value };
        }
        case 'note.create': {
          const value = await storage.createNote(body.folder ?? null, body.title);
          this.sync?.noteChanged();
          this.search?.noteChanged(value.path);
          return { ok: true, value };
        }
        case 'note.rename': {
          const oldPath = body.path;
          const value = await storage.renameNote(oldPath, body.title);
          this.sync?.noteChanged();
          this.search?.noteRemoved(oldPath);
          this.search?.noteChanged(value.path);
          return { ok: true, value };
        }
        case 'note.move': {
          const oldPath = body.path;
          const value = await storage.moveNote(oldPath, body.folder ?? null);
          this.sync?.noteChanged();
          this.search?.noteRemoved(oldPath);
          this.search?.noteChanged(value.path);
          return { ok: true, value };
        }
        case 'note.delete': {
          const value = await storage.deleteNote(body.path);
          this.sync?.noteChanged();
          this.search?.noteRemoved(body.path);
          return { ok: true, value };
        }
        case 'folder.create': {
          const value = await storage.createFolder(body.parent ?? null, body.name);
          this.sync?.noteChanged();
          return { ok: true, value };
        }
        case 'folder.rename': {
          const value = await storage.renameFolder(body.path, body.name);
          this.sync?.noteChanged();
          void this.search?.rebuild();
          return { ok: true, value };
        }
        case 'folder.delete': {
          const value = await storage.deleteFolder(body.path, body.recursive === true);
          this.sync?.noteChanged();
          void this.search?.rebuild();
          return { ok: true, value };
        }
        default:
          throw new NotebookError('notebook/not-found', `Unknown notebook endpoint: ${String(endpoint)}`);
      }
    } catch (error) {
      return rpcFailure(error);
    }
  }

  /** Ensure a normalized path is accepted (used by future consumers/tests). */
  normalizePath(value) {
    return normalizeRelative(value);
  }

  /** Ensure a note path is accepted (used by future consumers/tests). */
  normalizeNotePath(value) {
    return assertNotePath(value);
  }

  /** Current notebook root directory (absolute path), for Host↔Host consumers. */
  getRoot() {
    return this.root;
  }

  /**
   * Subscribe to root-directory changes. Returns a disposer.
   * @param {(root: string) => void} listener
   */
  onChange(listener) {
    this.rootListeners.add(listener);
    return () => {
      this.rootListeners.delete(listener);
    };
  }

  emitRootChange() {
    for (const listener of Array.from(this.rootListeners)) {
      try {
        listener(this.root);
      } catch (error) {
        console.warn('notebook: root change listener failed', error);
      }
    }
  }

  async dispose() {
    this.sync?.dispose();
    void this.search?.dispose();
    this.storage = null;
    this.rootListeners.clear();
  }
}
