/** RPC runtime for the `/notebook` channel: settings, storage and endpoint dispatch. */
import path from 'node:path';

import { NotebookError } from './errors.js';
import { normalizeRelative, assertNotePath } from './paths.js';
import { SettingsStore } from './settings.js';
import { NotebookStorage } from './storage.js';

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
    this.settings = new SettingsStore({ dshHome: options.dshHome });
    this.storage = null;
    this.settingsReady = null;
    this.storageReady = null;
  }

  async ensureSettings() {
    if (this.settingsReady === null) {
      this.settingsReady = this.settings.load().catch((error) => {
        this.settingsReady = null;
        throw error;
      });
    }
    return this.settingsReady;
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
          return { ok: true, value: saved };
        }
        case 'settings.test':
          await this.ensureSettings();
          return { ok: true, value: await this.settings.testProvider(body.provider) };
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
        case 'note.write':
          return { ok: true, value: await storage.writeNote(body.path, body.content, body.baseVersion) };
        case 'note.create':
          return { ok: true, value: await storage.createNote(body.folder ?? null, body.title) };
        case 'note.rename':
          return { ok: true, value: await storage.renameNote(body.path, body.title) };
        case 'note.move':
          return { ok: true, value: await storage.moveNote(body.path, body.folder ?? null) };
        case 'note.delete':
          return { ok: true, value: await storage.deleteNote(body.path) };
        case 'folder.create':
          return { ok: true, value: await storage.createFolder(body.parent ?? null, body.name) };
        case 'folder.rename':
          return { ok: true, value: await storage.renameFolder(body.path, body.name) };
        case 'folder.delete':
          return { ok: true, value: await storage.deleteFolder(body.path, body.recursive === true) };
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

  async dispose() {
    this.storage = null;
  }
}
