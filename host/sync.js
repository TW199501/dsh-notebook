/** Generic two-way sync between the notebook root and one enabled provider. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NotebookError } from './errors.js';
import { normalizeRelative } from './paths.js';

const STATE_VERSION = 1;
const SYNC_DIR = '.sync';
const STATE_FILE = 'state.json';
const MAX_NOTE_BYTES = 1024 * 1024;
const AUTO_SYNC_DELAY = 30000;
const AUTO_PULL_INTERVAL = 60000;

const PROVIDER_MODULES = {
  github: new URL('./providers/github.js', import.meta.url),
  google: new URL('./providers/google.js', import.meta.url),
  webdav: new URL('./providers/webdav.js', import.meta.url),
  s3: new URL('./providers/s3.js', import.meta.url),
};

function syncError(code, message, details = {}) {
  return new NotebookError(code, message, details);
}

function hashContent(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, 'Z');
}

function conflictName(relative) {
  const base = relative.endsWith('.md') ? relative.slice(0, -3) : relative;
  return `${base}.conflict-${timestamp()}.md`;
}

async function atomicWrite(absolute, content, mode = 0o600) {
  const dir = path.dirname(absolute);
  await fs.mkdir(dir, { recursive: true });
  const temporary = path.join(dir, `.${path.basename(absolute)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  try {
    await fs.writeFile(temporary, content, { encoding: 'utf8', mode });
    await fs.rename(temporary, absolute);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export class SyncManager {
  /**
   * @param {{ settings: import('./settings.js').SettingsStore, root: string, pullIntervalMs?: number }} options
   */
  constructor(options) {
    this.settings = options.settings;
    this.root = options.root;
    this.providerFactory = options.providerFactory ?? null;
    this.pullIntervalMs =
      Number.isFinite(options.pullIntervalMs) && options.pullIntervalMs > 0
        ? options.pullIntervalMs
        : AUTO_PULL_INTERVAL;
    this.timer = null;
    this.pullTimer = null;
    this.running = null;
    this.lastError = null;
    this.disposed = false;
  }

  setRoot(root) {
    this.root = root;
    this.lastError = null;
  }

  /**
   * Periodically pull remote changes while a provider is enabled.
   *
   * Pull only applies remote additions and updates; it never pushes local
   * edits or mirrors local/remote deletions. Two-way sync still runs after
   * local writes (debounced) and on demand through `now('both')`.
   */
  startAutoPull() {
    if (this.disposed) return;
    if (this.getSyncConfig().provider === 'off') {
      this.stopAutoPull();
      return;
    }
    if (this.pullTimer !== null) return;
    this.pullTimer = setInterval(() => {
      if (this.disposed || this.getSyncConfig().provider === 'off') return;
      void this.now('pull').catch((error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
      });
    }, this.pullIntervalMs);
    this.pullTimer.unref?.();
  }

  stopAutoPull() {
    if (this.pullTimer !== null) {
      clearInterval(this.pullTimer);
      this.pullTimer = null;
    }
  }

  getSyncConfig() {
    return this.settings.state.sync;
  }

  async loadProvider(name) {
    const providerName = name ?? this.getSyncConfig().provider;
    const config = this.getSyncConfig()[providerName] ?? {};
    const secrets = await this.settings.secretValues(providerName);
    const args = { name: providerName, config, secrets, root: this.root, syncDir: path.join(this.root, SYNC_DIR) };
    if (this.providerFactory !== null) return this.providerFactory(providerName, args);
    if (!PROVIDER_MODULES[providerName]) throw syncError('sync/disabled', 'Sync is off');
    const module = await import(PROVIDER_MODULES[providerName].href);
    return module.createProvider(args);
  }

  async test(name) {
    if (name === 'off' || name === undefined) return { ok: true, detail: 'Sync is off.' };
    if (name === 'local') return { ok: true, detail: 'Local storage is active.' };
    try {
      const provider = await this.loadProvider(name);
      return await provider.test();
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  statePath() {
    return path.join(this.root, SYNC_DIR, STATE_FILE);
  }

  async readState() {
    let parsed = null;
    try {
      parsed = JSON.parse(await fs.readFile(this.statePath(), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') this.lastError = String(error?.message || error);
    }
    const provider = this.getSyncConfig().provider;
    if (parsed === null || parsed.version !== STATE_VERSION || parsed.provider !== provider) {
      return { version: STATE_VERSION, provider, lastSyncAt: null, lastError: this.lastError, files: {} };
    }
    return {
      version: STATE_VERSION,
      provider,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      files: parsed.files !== null && typeof parsed.files === 'object' ? parsed.files : {},
    };
  }

  async writeState(state) {
    await atomicWrite(this.statePath(), JSON.stringify(state, null, 2) + '\n', 0o600);
  }

  async localFiles() {
    const files = new Map();
    const root = await fs.realpath(this.root);
    const walk = async (absolute) => {
      const entries = await fs.readdir(absolute, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const child = path.join(absolute, entry.name);
        if (entry.isDirectory()) {
          await walk(child);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const info = await fs.stat(child);
          if (info.size > MAX_NOTE_BYTES) continue;
          const content = await fs.readFile(child, 'utf8');
          const relative = path.relative(root, child).split(path.sep).join('/');
          files.set(relative, { hash: hashContent(content), size: info.size });
        }
      }
    };
    await walk(root);
    return files;
  }

  async status() {
    const provider = this.getSyncConfig().provider;
    if (provider === 'off') {
      return { provider, lastSyncAt: null, lastError: null, pending: 0, running: this.running !== null };
    }
    const [state, local] = await Promise.all([this.readState(), this.localFiles()]);
    let pending = 0;
    for (const [relative, file] of local) {
      if (state.files[relative]?.localHash !== file.hash) pending += 1;
    }
    for (const relative of Object.keys(state.files)) {
      if (!local.has(relative)) pending += 1;
    }
    return {
      provider,
      lastSyncAt: state.lastSyncAt,
      lastError: this.lastError ?? state.lastError ?? null,
      pending,
      running: this.running !== null,
    };
  }

  /** Serialize sync runs; a second call waits for the first. */
  async now(direction = 'both') {
    if (!['both', 'pull', 'push'].includes(direction)) {
      throw syncError('sync/invalid-direction', `Unknown sync direction ${String(direction)}`);
    }
    if (this.getSyncConfig().provider === 'off') {
      throw syncError('sync/disabled', 'Sync is off');
    }
    if (this.running !== null) return this.running;
    this.running = this.run(direction)
      .catch((error) => {
        // Provider loading and setup errors happen before run()'s own catch;
        // record them here so background callers still surface them in status.
        this.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async run(direction) {
    const provider = await this.loadProvider();
    const [local, remote, state] = await Promise.all([this.localFiles(), provider.list(), this.readState()]);
    const report = {
      direction,
      provider: this.getSyncConfig().provider,
      at: new Date().toISOString(),
      pushed: 0,
      pulled: 0,
      deletedLocal: 0,
      deletedRemote: 0,
      conflicts: 0,
      errors: [],
    };
    const paths = new Set([...local.keys(), ...remote.keys(), ...Object.keys(state.files)]);
    const root = await fs.realpath(this.root);

    const readLocal = async (relative) => {
      const absolute = path.resolve(root, ...relative.split('/'));
      const content = await fs.readFile(absolute, 'utf8');
      if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_BYTES) {
        throw syncError('notebook/too-large', 'Note is larger than 1 MiB', { path: relative });
      }
      return content;
    };

    const writeLocal = async (relative, content) => {
      const absolute = path.resolve(root, ...relative.split('/'));
      await atomicWrite(absolute, content, 0o644);
      return hashContent(content);
    };

    const removeLocal = async (relative) => {
      await fs.rm(path.resolve(root, ...relative.split('/')), { force: true });
    };

    const pull = async (relative, remoteInfo) => {
      const content = await provider.read(relative);
      if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_BYTES) {
        throw syncError('notebook/too-large', 'Remote note is larger than 1 MiB', { path: relative });
      }
      const localHash = await writeLocal(relative, content);
      state.files[relative] = {
        localHash,
        remoteHash: remoteInfo.hash,
        remoteId: remoteInfo.id ?? null,
      };
      report.pulled += 1;
    };

    const push = async (relative, localInfo, remoteInfo) => {
      const content = await readLocal(relative);
      const written = await provider.write(relative, content, remoteInfo);
      state.files[relative] = {
        localHash: localInfo.hash,
        remoteHash: written?.hash ?? localInfo.hash,
        remoteId: written?.id ?? remoteInfo?.id ?? null,
      };
      report.pushed += 1;
    };

    const removeRemote = async (relative, remoteInfo) => {
      await provider.remove(relative, remoteInfo);
      delete state.files[relative];
      report.deletedRemote += 1;
    };

    const conflict = async (relative) => {
      const remoteContent = await provider.read(relative);
      let target = conflictName(relative);
      let index = 2;
      while (local.has(target) || (await fs.stat(path.resolve(root, ...target.split('/'))).catch(() => null)) !== null) {
        target = conflictName(relative).replace(/\.md$/, ` (${index}).md`);
        index += 1;
      }
      await writeLocal(target, remoteContent);
      report.conflicts += 1;
    };

    try {
      for (const relative of Array.from(paths).sort()) {
        let normalized;
        try {
          normalized = normalizeRelative(relative, { allowEmpty: false });
          if (!normalized.toLowerCase().endsWith('.md')) continue;
        } catch {
          continue;
        }
        const localInfo = local.get(normalized);
        const remoteInfo = remote.get(normalized);
        const previous = state.files[normalized];

        if (localInfo && remoteInfo) {
          const localChanged = previous?.localHash !== localInfo.hash;
          const remoteChanged = previous?.remoteHash !== remoteInfo.hash;
          if (!localChanged && !remoteChanged) continue;
          if (localInfo.hash === remoteInfo.hash) {
            state.files[normalized] = { localHash: localInfo.hash, remoteHash: remoteInfo.hash, remoteId: remoteInfo.id ?? null };
            continue;
          }
          if (direction === 'pull') {
            if (remoteChanged && !localChanged) await pull(normalized, remoteInfo);
            continue;
          }
          if (direction === 'push') {
            if (localChanged) await push(normalized, localInfo, remoteInfo);
            continue;
          }
          if (localChanged && remoteChanged) await conflict(normalized);
          if (localChanged) await push(normalized, localInfo, remoteInfo);
          else await pull(normalized, remoteInfo);
          continue;
        }

        if (localInfo && !remoteInfo) {
          if (direction === 'pull') {
            // Mirror a remote deletion only when the local copy is unchanged
            // since the last sync. Local edits and new local notes are left
            // for two-way sync.
            if (previous && previous.localHash === localInfo.hash) {
              await removeLocal(normalized);
              delete state.files[normalized];
              report.deletedLocal += 1;
            }
            continue;
          }
          if (previous && previous.localHash === localInfo.hash) {
            // The remote copy disappeared after the last sync: mirror the deletion.
            await removeLocal(normalized);
            delete state.files[normalized];
            report.deletedLocal += 1;
            continue;
          }
          await push(normalized, localInfo, null);
          continue;
        }

        if (!localInfo && remoteInfo) {
          if (direction === 'push') continue;
          if (direction === 'pull') {
            // A pull never propagates a local deletion to the remote. Skip
            // files the remote has not changed since the last sync.
            if (previous && previous.remoteHash === remoteInfo.hash) continue;
            await pull(normalized, remoteInfo);
            continue;
          }
          if (previous && previous.remoteHash === remoteInfo.hash) {
            await removeRemote(normalized, remoteInfo);
            continue;
          }
          await pull(normalized, remoteInfo);
        }
      }
      state.lastSyncAt = new Date().toISOString();
      state.lastError = null;
      this.lastError = null;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      state.lastError = this.lastError;
      report.errors.push(this.lastError);
      await this.writeState(state).catch(() => {});
      throw error;
    }
    await this.writeState(state);
    return report;
  }

  /** Debounced automatic push after local writes; failures stay in status. */
  noteChanged() {
    if (this.getSyncConfig().provider === 'off' || this.disposed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.now('both').catch((error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
      });
    }, AUTO_SYNC_DELAY);
    this.timer.unref?.();
  }

  dispose() {
    this.disposed = true;
    this.stopAutoPull();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
