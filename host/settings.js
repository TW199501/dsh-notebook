/** Global notebook settings and secret *status* (values never leave the Host). */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NotebookError } from './errors.js';
import { expandHome } from './paths.js';

export const SYNC_PROVIDERS = ['off', 'google', 'github', 'webdav', 's3'];

const ENV_SECRETS = {
  google: ['DSH_NOTEBOOK_GOOGLE_CLIENT_SECRET', 'DSH_NOTEBOOK_GOOGLE_REFRESH_TOKEN'],
  github: ['DSH_NOTEBOOK_GITHUB_TOKEN', 'DSH_NOTEBOOK_GITHUB_PAT'],
  webdav: ['DSH_NOTEBOOK_WEBDAV_PASSWORD'],
  s3: ['DSH_NOTEBOOK_S3_SECRET_ACCESS_KEY'],
};

const SECRET_FIELDS = {
  google: ['clientSecret', 'refreshToken'],
  github: ['token'],
  webdav: ['password'],
  s3: ['secretAccessKey'],
};

const CREDENTIAL_REFS = {
  google: {
    clientSecret: 'DSH_NOTEBOOK_GOOGLE_CLIENT_SECRET',
    refreshToken: 'DSH_NOTEBOOK_GOOGLE_REFRESH_TOKEN',
  },
  github: { token: 'DSH_NOTEBOOK_GITHUB_TOKEN' },
  webdav: { password: 'DSH_NOTEBOOK_WEBDAV_PASSWORD' },
  s3: { secretAccessKey: 'DSH_NOTEBOOK_S3_SECRET_ACCESS_KEY' },
};

function defaultSync() {
  return {
    provider: 'off',
    google: { folderId: '', mode: 'oauth', clientId: '' },
    github: { owner: '', repo: '', branch: 'main', path: '', allowPublic: false },
    webdav: { baseUrl: '', path: 'notebook', username: '' },
    s3: { endpoint: '', region: '', bucket: '', prefix: 'notebook', accessKeyId: '' },
  };
}

export const NOTES_SORTS = ['updated-desc', 'updated-asc', 'title-asc', 'title-desc'];

// 1.4.0 wrote a plain number. 720 was the shipped default and 780 is the
// value shown by the old settings UI; an explicit lineWidthMode (added in
// 1.5.0) distinguishes a deliberate custom width from those legacy defaults.
const LEGACY_LINE_WIDTH_DEFAULTS = [720, 780];

/** Default editor/note preferences (the "official" defaults). */
export function defaultNotes() {
  return {
    defaultMode: 'wysiwyg',
    fontSize: 15,
    lineWidth: 780,
    lineWidthMode: 'auto',
    autosaveMs: 800,
    sort: 'updated-desc',
    template: '',
    // null = follow the model selected in the chat composer.
    aiModel: null,
  };
}

/** Keep only a well-formed provider/model selection; null means "follow chat". */
function normalizeAiModel(value) {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
  const provider = typeof value.provider === 'string' ? value.provider.trim() : '';
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  if (provider === '' || model === '') return null;
  const normalized = { provider: provider.slice(0, 200), model: model.slice(0, 300) };
  if (typeof value.reasoningEffort === 'string' && value.reasoningEffort.trim() !== '') {
    normalized.reasoningEffort = value.reasoningEffort.trim().slice(0, 100);
  }
  return normalized;
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function mergeNotes(value) {
  const defaults = defaultNotes();
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const lineWidth = clampNumber(value.lineWidth, defaults.lineWidth, 480, 1200);
  const lineWidthMode =
    value.lineWidthMode === 'auto' || value.lineWidthMode === 'custom'
      ? value.lineWidthMode
      : LEGACY_LINE_WIDTH_DEFAULTS.includes(lineWidth)
        ? 'auto'
        : 'custom';
  return {
    defaultMode: value.defaultMode === 'markdown' ? 'markdown' : 'wysiwyg',
    fontSize: clampNumber(value.fontSize, defaults.fontSize, 12, 24),
    lineWidth,
    lineWidthMode,
    autosaveMs: clampNumber(value.autosaveMs, defaults.autosaveMs, 300, 5000),
    sort: NOTES_SORTS.includes(value.sort) ? value.sort : defaults.sort,
    template: typeof value.template === 'string' ? value.template.slice(0, 20000) : '',
    aiModel: normalizeAiModel(value.aiModel),
  };
}

/**
 * @param {string} dshHome absolute `$DSH_HOME`.
 */
export function defaultSettings(dshHome) {
  const configDir = path.join(dshHome, 'notebook');
  return {
    configDir,
    settingsFile: path.join(configDir, 'settings.json'),
    secretsFile: path.join(configDir, 'secrets.json'),
    local: { dir: path.join(configDir, 'notes') },
    sync: defaultSync(),
    search: { mode: 'auto', maxResults: 50, indexDir: '.index' },
    notes: defaultNotes(),
  };
}

function mergeSearch(value) {
  const defaults = { mode: 'auto', maxResults: 50, indexDir: '.index' };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const mode = ['auto', 'ripgrep', 'fts', 'off'].includes(value.mode) ? value.mode : 'auto';
  const maxResults = Math.min(200, Math.max(1, Number(value.maxResults) || 50));
  const indexDir = String(value.indexDir || '.index').replace(/^\/+|\/+$/g, '').slice(0, 120) || '.index';
  return { mode, maxResults, indexDir };
}

function mergeSync(value) {
  const defaults = defaultSync();
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const provider = SYNC_PROVIDERS.includes(value.provider) ? value.provider : 'off';
  const sync = { ...defaults, provider };
  for (const providerName of ['google', 'github', 'webdav', 's3']) {
    if (value[providerName] !== null && typeof value[providerName] === 'object' && !Array.isArray(value[providerName])) {
      sync[providerName] = { ...defaults[providerName], ...value[providerName] };
    }
  }
  sync.github.allowPublic = value.github?.allowPublic === true;
  sync.github.branch = String(sync.github.branch || 'main').slice(0, 120);
  sync.github.owner = String(sync.github.owner || '').slice(0, 120);
  sync.github.repo = String(sync.github.repo || '').slice(0, 120);
  sync.github.path = String(sync.github.path || '').replace(/^\/+|\/+$/g, '').slice(0, 240);
  sync.google.folderId = String(sync.google.folderId || '').slice(0, 240);
  sync.google.clientId = String(sync.google.clientId || '').slice(0, 500);
  sync.google.mode = sync.google.mode === 'service' ? 'service' : 'oauth';
  sync.webdav.baseUrl = String(sync.webdav.baseUrl || '').slice(0, 500);
  sync.webdav.path = String(sync.webdav.path || '').replace(/^\/+|\/+$/g, '').slice(0, 240);
  sync.webdav.username = String(sync.webdav.username || '').slice(0, 200);
  sync.s3.endpoint = String(sync.s3.endpoint || '').slice(0, 500);
  sync.s3.region = String(sync.s3.region || '').slice(0, 80);
  sync.s3.bucket = String(sync.s3.bucket || '').slice(0, 200);
  sync.s3.prefix = String(sync.s3.prefix || '').replace(/^\/+|\/+$/g, '').slice(0, 240);
  sync.s3.accessKeyId = String(sync.s3.accessKeyId || '').slice(0, 300);
  return sync;
}

function assertString(value, field, max = 500) {
  if (typeof value !== 'string') throw new NotebookError('notebook/invalid-settings', `${field} must be a string`);
  if (value.length > max) throw new NotebookError('notebook/invalid-settings', `${field} is too long`);
  return value;
}

async function validateDirectory(directory) {
  let absolute;
  try {
    absolute = path.resolve(expandHome(directory));
  } catch (error) {
    return { ok: false, exists: false, writable: false, reason: error.message, absolute: null };
  }
  let info;
  try {
    info = await fs.stat(absolute);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { ok: true, exists: false, writable: false, reason: null, absolute };
    }
    return { ok: false, exists: false, writable: false, reason: error.message, absolute };
  }
  if (!info.isDirectory()) {
    return { ok: false, exists: true, writable: false, reason: 'Path is not a directory.', absolute };
  }
  try {
    await fs.access(absolute, fsConstants.W_OK);
  } catch (error) {
    return { ok: false, exists: true, writable: false, reason: 'Folder is not writable.', absolute };
  }
  return { ok: true, exists: true, writable: true, reason: null, absolute };
}

export class SettingsStore {
  /** @param {{ dshHome: string }} options */
  constructor(options) {
    this.credentials = options.credentials ?? null;
    const defaults = defaultSettings(options.dshHome);
    this.configDir = defaults.configDir;
    this.settingsFile = defaults.settingsFile;
    this.secretsFile = defaults.secretsFile;
    this.defaults = defaults;
    this.state = { local: { ...defaults.local }, sync: defaultSync(), search: mergeSearch(null), notes: defaultNotes() };
    this.loadError = null;
  }

  async load() {
    await fs.mkdir(this.configDir, { recursive: true, mode: 0o700 });
    let parsed = null;
    try {
      parsed = JSON.parse(await fs.readFile(this.settingsFile, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') this.loadError = String(error?.message || error);
    }
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const directory = typeof parsed.local?.dir === 'string' && parsed.local.dir.trim() !== ''
        ? parsed.local.dir
        : this.defaults.local.dir;
      try {
        this.state = {
          local: { dir: path.resolve(expandHome(directory)) },
          sync: mergeSync(parsed.sync),
          search: mergeSearch(parsed.search),
          notes: mergeNotes(parsed.notes),
        };
      } catch (error) {
        this.loadError = String(error?.message || error);
        this.state = { local: { dir: this.defaults.local.dir }, sync: mergeSync(parsed.sync), search: mergeSearch(parsed.search), notes: mergeNotes(parsed.notes) };
      }
    }
    return this.read();
  }

  async read() {
    return {
      local: { dir: this.state.local.dir },
      sync: structuredClone(this.state.sync),
      search: structuredClone(this.state.search),
      notes: structuredClone(this.state.notes),
      secrets: await this.secretStatus(),
      configDir: this.configDir,
      defaultDir: this.defaults.local.dir,
      loadError: this.loadError,
    };
  }

  async write(payload) {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new NotebookError('notebook/invalid-settings', 'Settings must be an object');
    }
    const directory = assertString(payload.local?.dir, 'local.dir');
    const validation = await validateDirectory(directory);
    if (!validation.ok) {
      throw new NotebookError('notebook/invalid-settings', validation.reason || 'Invalid notebook folder', {
        field: 'local.dir',
      });
    }
    // A missing directory is created now; an existing one must stay writable.
    await fs.mkdir(validation.absolute, { recursive: true });
    const sync = mergeSync(payload.sync);
    const search = mergeSearch(payload.search);
    const notes = payload.notes === undefined ? structuredClone(this.state.notes) : mergeNotes(payload.notes);
    const next = { local: { dir: validation.absolute }, sync, search, notes };
    if (payload.secrets !== undefined) await this.writeSecrets(payload.secrets);
    await fs.mkdir(this.configDir, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.configDir, `.settings.tmp-${process.pid}-${Date.now()}`);
    try {
      await fs.writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temporary, this.settingsFile);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw new NotebookError('notebook/invalid-settings', 'Could not save the settings', {
        cause: String(error?.message || error),
      });
    }
    this.state = next;
    this.loadError = null;
    return this.read();
  }

  async dirValidate(directory) {
    const validation = await validateDirectory(directory);
    return {
      ok: validation.ok,
      exists: validation.exists,
      writable: validation.writable,
      reason: validation.reason,
      path: validation.absolute,
    };
  }

  async testProvider(provider) {
    if (provider === 'off') return { ok: true, detail: 'Sync is off.' };
    if (provider === 'local') {
      const validation = await validateDirectory(this.state.local.dir);
      return { ok: validation.ok, detail: validation.reason || 'Local folder is usable.' };
    }
    if (!SYNC_PROVIDERS.includes(provider)) {
      return { ok: false, detail: `Unknown provider ${String(provider)}.` };
    }
    return { ok: false, detail: 'Cloud sync provider test is handled by the sync manager.' };
  }

  async readSecrets() {
    let file = null;
    try {
      file = JSON.parse(await fs.readFile(this.secretsFile, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') file = null;
    }
    return file !== null && typeof file === 'object' && !Array.isArray(file) ? file : {};
  }

  /**
   * Secret values for one provider, environment first and the 0600 file second.
   * @param {'google'|'github'|'webdav'|'s3'} provider
   */
  async secretValues(provider) {
    const file = await this.readSecrets();
    const values = {};
    for (const field of SECRET_FIELDS[provider] ?? []) {
      const ref = CREDENTIAL_REFS[provider]?.[field];
      let resolved = null;
      if (this.credentials !== null && ref !== undefined) {
        try {
          const credential = await this.credentials.resolve(ref);
          if (typeof credential?.value === 'string' && credential.value !== '') resolved = credential.value;
        } catch {
          /* credentials are optional */
        }
      }
      if (resolved !== null) {
        values[field] = resolved;
        continue;
      }
      const env = ref === undefined ? '' : process.env[ref];
      if (typeof env === 'string' && env !== '') {
        values[field] = env;
        continue;
      }
      const stored = file?.[provider]?.[field];
      if (typeof stored === 'string' && stored !== '') values[field] = stored;
    }
    return values;
  }

  /**
   * Merge non-empty secret fields into the 0600 file; never returns the values.
   * @param {Record<string, Record<string, string>>} incoming
   */
  async writeSecrets(incoming) {
    if (incoming === null || typeof incoming !== 'object' || Array.isArray(incoming)) return;
    const file = await this.readSecrets();
    let fileChanged = false;
    for (const provider of Object.keys(SECRET_FIELDS)) {
      const fields = incoming[provider];
      if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) continue;
      for (const field of SECRET_FIELDS[provider]) {
        if (typeof fields[field] !== 'string') continue;
        const value = fields[field].trim();
        if (value === '') continue;
        const ref = CREDENTIAL_REFS[provider]?.[field];
        if (this.credentials !== null && ref !== undefined) {
          try {
            await this.credentials.set(ref, value.slice(0, 10000));
            continue;
          } catch {
            /* fall back to the 0600 file */
          }
        }
        file[provider] = file[provider] ?? {};
        file[provider][field] = value.slice(0, 10000);
        fileChanged = true;
      }
    }
    if (!fileChanged) return;
    const temporary = `${this.secretsFile}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(temporary, JSON.stringify(file, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(temporary, 0o600).catch(() => {});
    await fs.rename(temporary, this.secretsFile);
    await fs.chmod(this.secretsFile, 0o600).catch(() => {});
  }

  async secretStatus() {
    const status = {};
    for (const provider of Object.keys(ENV_SECRETS)) {
      const values = await this.secretValues(provider);
      status[provider] = SECRET_FIELDS[provider].some((field) => typeof values[field] === 'string' && values[field] !== '');
    }
    return status;
  }

  getRoot() {
    return this.state.local.dir;
  }

  /** Current note preferences (read-only view; callers copy what they need). */
  getNotes() {
    return this.state.notes;
  }

  getConfigDir() {
    return this.configDir;
  }
}

export { validateDirectory };
