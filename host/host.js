/** RPC runtime for the `/notebook` channel: settings, storage and endpoint dispatch. */
import path from 'node:path';

import { NotebookError } from './errors.js';
import { normalizeRelative, assertNotePath, noteTitle } from './paths.js';
import {
  OPTIMIZE_ACTIONS,
  PROTECTED_FOLDERS,
  buildOptimizeMessages,
  buildOrganizeMessages,
  isProtectedPath,
  normalizeOptimizedMarkdown,
  parseJsonLoose,
  validateOrganizePlan,
} from './ai.js';
import { SettingsStore } from './settings.js';
import { NotebookStorage } from './storage.js';
import { SearchManager } from './search.js';
import { SyncManager } from './sync.js';
import { downloadsDirectory, revealInFileManager, writeDownload } from './downloads.js';
import { EditorUpdateDispatcher } from './editor-update.js';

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
   * @param {{ dshHome: string, version: string, tiptapVersion?: string, downloadsDir?: string }} options
   */
  constructor(options) {
    this.dshHome = options.dshHome;
    this.version = options.version;
    this.tiptapVersion = typeof options.tiptapVersion === 'string' ? options.tiptapVersion : '';
    this.tiptapCheck = null;
    this.editorUpdater =
      options.editorUpdater ??
      new EditorUpdateDispatcher({
        getToken: async () => {
          try {
            const values = await this.settings.secretValues('github');
            return typeof values.token === 'string' && values.token !== '' ? values.token : null;
          } catch (error) {
            return null;
          }
        },
      });
    this.services = options.services ?? {};
    this.settings = new SettingsStore({ dshHome: options.dshHome, credentials: options.credentials });
    this.storage = null;
    this.sync = null;
    this.search = null;
    this.settingsReady = null;
    this.storageReady = null;
    this.root = path.join(options.dshHome, 'notebook', 'notes');
    this.rootListeners = new Set();
    // Tests may inject a temporary folder; production resolves the real
    // per-user Downloads directory through os.homedir() at download time.
    this.downloadsDir = typeof options.downloadsDir === 'string' ? options.downloadsDir : null;
    this.lastDownloadPath = null;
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
      this.sync.startAutoPull();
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
      tiptap: this.tiptapVersion,
      root: this.settings.getRoot(),
      storage: storage === null ? { ok: false, error: storageError } : { ok: true },
    };
  }

  /**
   * Resolve the model for AI features: a model pinned in Settings → Notes
   * when one is set, otherwise the model selected in the chat composer.
   * A pinned selection whose provider is no longer registered falls back to
   * the chat model so AI never targets a provider the user is not using.
   */
  async aiContext() {
    await this.ensureSettings();
    let llm = null;
    let defaultModel = null;
    try {
      llm = typeof this.services.llm === 'function' ? this.services.llm() : null;
      defaultModel = typeof this.services.defaultModel === 'function' ? this.services.defaultModel() : null;
    } catch (error) {
      llm = null;
      defaultModel = null;
    }
    const notes = typeof this.settings.getNotes === 'function' ? this.settings.getNotes() : null;
    const saved = notes && notes.aiModel && typeof notes.aiModel === 'object' ? notes.aiModel : null;
    let selection = null;
    let source = 'chat';
    if (saved) {
      let providerAvailable = true;
      if (llm && typeof llm.listProviders === 'function') {
        try {
          const providers = llm.listProviders();
          providerAvailable =
            Array.isArray(providers) && providers.some((provider) => provider && provider.id === saved.provider);
        } catch (error) {
          providerAvailable = false;
        }
      }
      if (providerAvailable) {
        selection = { provider: saved.provider, model: saved.model };
        if (typeof saved.reasoningEffort === 'string' && saved.reasoningEffort !== '') {
          selection.reasoningEffort = saved.reasoningEffort;
        }
        source = 'note';
      }
    }
    if (selection === null) {
      try {
        selection =
          defaultModel && typeof defaultModel.currentSelection === 'function'
            ? defaultModel.currentSelection()
            : null;
      } catch (error) {
        selection = null;
      }
    }
    if (llm === null || llm === undefined || selection === null || !selection.provider || !selection.model) {
      throw new NotebookError(
        'notebook/ai-unavailable',
        'AI model is not configured. Choose a model in Settings → Notes or the chat composer.',
      );
    }
    return { llm, selection, source };
  }

  async aiInfo() {
    try {
      const { selection, source } = await this.aiContext();
      return {
        available: true,
        provider: selection.provider,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort ?? null,
        modelLabel: `${selection.provider}/${selection.model}`,
        source,
        protectedFolders: PROTECTED_FOLDERS.slice(),
      };
    } catch (error) {
      return {
        available: false,
        provider: null,
        model: null,
        reasoningEffort: null,
        modelLabel: '',
        source: null,
        protectedFolders: PROTECTED_FOLDERS.slice(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Describe the currently available AI models (providers the user is signed
   * in to / has configured) for the Settings → Notes model picker. Mirrors
   * the model catalog the chat composer uses.
   */
  async aiCatalog() {
    await this.ensureSettings();
    let llm = null;
    try {
      llm = typeof this.services.llm === 'function' ? this.services.llm() : null;
    } catch (error) {
      llm = null;
    }
    if (llm === null || llm === undefined || typeof llm.listProviders !== 'function') {
      throw new NotebookError('notebook/ai-unavailable', 'AI model list is unavailable.');
    }
    let providers = [];
    try {
      providers = llm.listProviders();
    } catch (error) {
      throw new NotebookError('notebook/ai-unavailable', 'Could not list AI providers.');
    }
    const groups = [];
    const failures = [];
    for (const provider of Array.isArray(providers) ? providers : []) {
      const id = provider && typeof provider.id === 'string' ? provider.id : '';
      if (id === '') continue;
      const name = provider && typeof provider.name === 'string' && provider.name !== '' ? provider.name : id;
      try {
        if (typeof llm.listModels !== 'function') throw new Error('Model listing is unavailable.');
        const listed = await llm.listModels(id);
        if (!Array.isArray(listed)) throw new Error('Provider returned no model list.');
        const entries = await Promise.all(
          listed.map(async (model) => {
            if (!model || typeof model.id !== 'string' || model.id === '') return null;
            const entry = {
              id: model.id,
              name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
            };
            if (typeof model.description === 'string' && model.description !== '') entry.description = model.description;
            if (model.badge && typeof model.badge === 'object') {
              entry.badge = { text: model.badge.text, tone: model.badge.tone };
            }
            if (typeof llm.resolveModelInfo === 'function') {
              try {
                const resolved = await llm.resolveModelInfo(id, model.id);
                if (resolved && resolved.reasoning) {
                  entry.reasoning = {
                    efforts: Array.isArray(resolved.reasoning.efforts)
                      ? resolved.reasoning.efforts.map((effort) => ({
                          id: effort.id,
                          name: effort.name,
                          ...(typeof effort.description === 'string' ? { description: effort.description } : {}),
                        }))
                      : [],
                    ...(typeof resolved.reasoning.defaultEffort === 'string'
                      ? { defaultEffort: resolved.reasoning.defaultEffort }
                      : {}),
                  };
                }
              } catch (error) {
                /* keep the model selectable using the adapter defaults */
              }
            }
            return entry;
          }),
        );
        const models = entries.filter(Boolean);
        if (models.length > 0) groups.push({ id, name, models });
      } catch (error) {
        failures.push({ id, name, message: error instanceof Error ? error.message : String(error) });
      }
    }
    let fallback = null;
    try {
      const defaultModel = typeof this.services.defaultModel === 'function' ? this.services.defaultModel() : null;
      const selection =
        defaultModel && typeof defaultModel.currentSelection === 'function'
          ? defaultModel.currentSelection()
          : null;
      if (selection && selection.provider && selection.model) {
        fallback = { provider: selection.provider, model: selection.model };
        if (selection.reasoningEffort !== undefined) fallback.reasoningEffort = selection.reasoningEffort;
      }
    } catch (error) {
      fallback = null;
    }
    return { groups, failures, default: fallback };
  }

  /** Run one one-shot model call through the DSH llm service. */
  async streamAi(context, messages, options = {}) {
    const timeoutMs = options.timeoutMs ?? 120000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let text = '';
    let finish = null;
    try {
      const stream = context.llm.stream({
        provider: context.selection.provider,
        model: context.selection.model,
        ...(context.selection.reasoningEffort === undefined ? {} : { reasoningEffort: context.selection.reasoningEffort }),
        system: messages.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: messages.user }] }],
        maxTokens: options.maxTokens ?? 8192,
        signal: controller.signal,
      });
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') text += chunk.text;
        else if (chunk.type === 'finish') finish = chunk.reason;
      }
    } catch (error) {
      if (controller.signal.aborted) throw new NotebookError('notebook/ai-timeout', 'AI request timed out.');
      const message = error instanceof Error ? error.message : String(error);
      throw new NotebookError('notebook/ai-failed', `AI request failed: ${message}`);
    } finally {
      clearTimeout(timer);
    }
    if (finish?.kind === 'max-tokens') {
      throw new NotebookError('notebook/ai-truncated', 'AI response was cut off; shorten the note or split it.');
    }
    if (finish?.kind === 'aborted' || finish?.kind === 'error') {
      throw new NotebookError('notebook/ai-failed', finish.failure?.message || 'AI request failed.');
    }
    return text;
  }

  async aiOptimize(payload) {
    await this.ensureSettings();
    const storage = await this.ensureStorage();
    const target = assertNotePath(payload.path);
    if (isProtectedPath(target)) {
      throw new NotebookError('notebook/protected', 'The tutor folder is read-only for AI.');
    }
    const action = typeof payload.action === 'string' ? payload.action : '';
    if (!Object.prototype.hasOwnProperty.call(OPTIMIZE_ACTIONS, action)) {
      throw new NotebookError('notebook/invalid-request', 'Unknown AI action.');
    }
    const context = await this.aiContext();
    const note = await storage.readNote(target);
    const messages = buildOptimizeMessages(action, noteTitle(target), note.content);
    const raw = await this.streamAi(context, messages);
    const markdown = normalizeOptimizedMarkdown(raw, note.content);
    if (markdown === '') throw new NotebookError('notebook/ai-failed', 'AI returned an empty note.');
    return { action, markdown, model: `${context.selection.provider}/${context.selection.model}` };
  }

  async aiOrganize() {
    await this.ensureSettings();
    const storage = await this.ensureStorage();
    const tree = await storage.tree();
    const notes = [];
    for (const item of tree.notes.slice(0, 80)) {
      if (isProtectedPath(item.path)) {
        notes.push({ ...item, protected: true });
        continue;
      }
      try {
        const note = await storage.readNote(item.path);
        notes.push({ ...item, content: note.content });
      } catch (error) {
        notes.push(item);
      }
    }
    const context = await this.aiContext();
    const messages = buildOrganizeMessages({ folders: tree.folders, notes });
    const raw = await this.streamAi(context, messages);
    let plan;
    try {
      plan = parseJsonLoose(raw);
    } catch (error) {
      throw new NotebookError('notebook/ai-invalid-plan', 'AI returned a plan that could not be read.');
    }
    const validated = validateOrganizePlan(plan, tree);
    return {
      summary: validated.summary,
      actions: validated.actions,
      skipped: validated.skipped,
      model: `${context.selection.provider}/${context.selection.model}`,
    };
  }

  async aiApplyOrganize(payload) {
    await this.ensureSettings();
    const storage = await this.ensureStorage();
    const tree = await storage.tree();
    const validated = validateOrganizePlan(
      { summary: '', actions: Array.isArray(payload.actions) ? payload.actions : [] },
      tree,
    );
    const applied = [];
    const errors = [];
    for (const action of validated.actions) {
      try {
        if (action.type === 'create-folder') {
          const parent = action.path.includes('/') ? action.path.slice(0, action.path.lastIndexOf('/')) : '';
          const name = action.path.slice(action.path.lastIndexOf('/') + 1);
          const created = await storage.createFolder(parent === '' ? null : parent, name);
          applied.push({ type: 'create-folder', path: created.path, requested: action.path });
        } else if (action.type === 'move-note') {
          const toFolder = action.to.includes('/') ? action.to.slice(0, action.to.lastIndexOf('/')) : null;
          const toTitle = action.to.slice(action.to.lastIndexOf('/') + 1).replace(/\.md$/i, '');
          const fromFolder = action.from.includes('/') ? action.from.slice(0, action.from.lastIndexOf('/')) : null;
          let current = action.from;
          if (toFolder !== fromFolder) {
            const moved = await storage.moveNote(current, toFolder);
            current = moved.path;
          }
          const currentTitle = current.slice(current.lastIndexOf('/') + 1).replace(/\.md$/i, '');
          if (currentTitle !== toTitle) {
            const renamed = await storage.renameNote(current, toTitle);
            current = renamed.path;
          }
          applied.push({ type: 'move-note', from: action.from, path: current });
        } else if (action.type === 'rename-note') {
          const toTitle = action.to.slice(action.to.lastIndexOf('/') + 1).replace(/\.md$/i, '');
          const renamed = await storage.renameNote(action.from, toTitle);
          applied.push({ type: 'rename-note', from: action.from, path: renamed.path });
        }
      } catch (error) {
        errors.push({ action, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { applied, skipped: validated.skipped, errors };
  }

  /** Current editor package versions and the latest TipTap update check. */

  editorStatus() {
    return {
      version: this.version,
      tiptap: this.tiptapVersion,
      latestTiptap: this.tiptapCheck?.latest ?? null,
      updateAvailable: this.tiptapCheck?.updateAvailable ?? null,
      checkedAt: this.tiptapCheck?.checkedAt ?? null,
    };
  }

  /**
   * Ask the npm registry for the latest @tiptap/react. Upgrading still needs a
   * rebuild and reinstall (the weekly update-editor workflow automates the
   * Pull Request), so this only reports availability.
   */
  async checkTiptapUpdate() {
    const current = this.tiptapVersion;
    const checkedAt = Date.now();
    let latest = null;
    let error = null;
    let controller = null;
    let timer = null;
    try {
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 8000);
      const response = await fetch('https://registry.npmjs.org/@tiptap/react/latest', {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`npm registry answered ${response.status}`);
      const data = await response.json();
      if (typeof data?.version === 'string') latest = data.version;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    const updateAvailable = latest === null || current === '' ? null : latest !== current;
    this.tiptapCheck = { latest, updateAvailable, checkedAt };
    return { current, latest, updateAvailable, checkedAt, error };
  }

  /** Write the current note into the OS Downloads folder, never overwriting. */
  async downloadNote(body) {
    const storage = await this.ensureStorage();
    const relative = typeof body?.path === 'string' ? body.path : '';
    const note = await storage.readNote(relative);
    const directory = this.downloadsDir ?? downloadsDirectory();
    const saved = await writeDownload({ title: noteTitle(relative), content: note.content, directory });
    this.lastDownloadPath = saved.path;
    return saved;
  }

  /** Reveal the file from the most recent download in Finder / Explorer. */
  async revealLastDownload() {
    if (this.lastDownloadPath === null) {
      throw new NotebookError('notebook/download-not-found', 'No downloaded file is available to reveal.');
    }
    await revealInFileManager(this.lastDownloadPath);
    return { ok: true, path: this.lastDownloadPath };
  }

  /** Trigger update → rebuild → checks → PR for the latest TipTap version. */
  async startTiptapUpdate() {
    await this.ensureSettings();
    const check = this.tiptapCheck;
    if (check === null || check.updateAvailable !== true || typeof check.latest !== 'string' || check.latest === '') {
      throw new NotebookError('notebook/update-unavailable', 'There is no newer TipTap version to update to.');
    }
    const existing = this.editorUpdater.status();
    if (existing.state === 'success' && existing.targetVersion === check.latest) return existing;
    return await this.editorUpdater.dispatch({
      currentVersion: this.tiptapVersion,
      targetVersion: check.latest,
    });
  }

  /** Refresh and return the current/last update workflow attempt. */
  async tiptapUpdateStatus() {
    await this.ensureSettings();
    return await this.editorUpdater.refresh();
  }

  async handle(endpoint, payload) {
    const body = asRecord(payload);
    try {
      switch (endpoint) {
        case 'ping':
          return { ok: true, value: await this.ping() };
        case 'editor.status':
          return { ok: true, value: this.editorStatus() };
        case 'editor.checkUpdate':
          return { ok: true, value: await this.checkTiptapUpdate() };
        case 'editor.startUpdate':
          return { ok: true, value: await this.startTiptapUpdate() };
        case 'editor.updateStatus':
          return { ok: true, value: await this.tiptapUpdateStatus() };
        case 'ai.info':
          return { ok: true, value: await this.aiInfo() };
        case 'ai.catalog':
          return { ok: true, value: await this.aiCatalog() };
        case 'ai.optimize':
          return { ok: true, value: await this.aiOptimize(body) };
        case 'ai.organize':
          return { ok: true, value: await this.aiOrganize() };
        case 'ai.applyOrganize':
          return { ok: true, value: await this.aiApplyOrganize(body) };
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
          if (saved.sync.provider === 'off') {
            this.sync?.stopAutoPull();
          } else {
            this.sync?.startAutoPull();
            // Saving settings with sync enabled performs one immediate
            // two-way sync. It runs in the background so the settings dialog
            // can close; failures are recorded in sync status.
            const pending = this.sync?.now('both');
            pending?.catch(() => {});
          }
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
        case 'note.download':
          return { ok: true, value: await this.downloadNote(body) };
        case 'note.revealDownload':
          return { ok: true, value: await this.revealLastDownload() };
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
