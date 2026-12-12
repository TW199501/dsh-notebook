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

function defaultSync() {
  return {
    provider: 'off',
    google: { folderId: '', mode: 'oauth' },
    github: { owner: '', repo: '', branch: 'main', path: '', allowPublic: false },
    webdav: { baseUrl: '', path: 'notebook', username: '' },
    s3: { endpoint: '', region: '', bucket: '', prefix: 'notebook' },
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
  };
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
  sync.google.mode = sync.google.mode === 'service' ? 'service' : 'oauth';
  sync.webdav.baseUrl = String(sync.webdav.baseUrl || '').slice(0, 500);
  sync.webdav.path = String(sync.webdav.path || '').replace(/^\/+|\/+$/g, '').slice(0, 240);
  sync.webdav.username = String(sync.webdav.username || '').slice(0, 200);
  sync.s3.endpoint = String(sync.s3.endpoint || '').slice(0, 500);
  sync.s3.region = String(sync.s3.region || '').slice(0, 80);
  sync.s3.bucket = String(sync.s3.bucket || '').slice(0, 200);
  sync.s3.prefix = String(sync.s3.prefix || '').replace(/^\/+|\/+$/g, '').slice(0, 240);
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
    const defaults = defaultSettings(options.dshHome);
    this.configDir = defaults.configDir;
    this.settingsFile = defaults.settingsFile;
    this.secretsFile = defaults.secretsFile;
    this.defaults = defaults;
    this.state = { local: { ...defaults.local }, sync: defaultSync() };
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
        };
      } catch (error) {
        this.loadError = String(error?.message || error);
        this.state = { local: { dir: this.defaults.local.dir }, sync: mergeSync(parsed.sync) };
      }
    }
    return this.read();
  }

  async read() {
    return {
      local: { dir: this.state.local.dir },
      sync: structuredClone(this.state.sync),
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
    const next = { local: { dir: validation.absolute }, sync };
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
    return { ok: false, detail: 'Cloud sync providers arrive in milestone B/C of this plan.' };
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

  async secretStatus() {
    const file = await this.readSecrets();
    const status = {};
    for (const provider of Object.keys(ENV_SECRETS)) {
      const env = ENV_SECRETS[provider].some((name) => typeof process.env[name] === 'string' && process.env[name] !== '');
      const stored = provider === 'google'
        ? Boolean(file.google?.clientSecret || file.google?.refreshToken)
        : provider === 'github'
          ? Boolean(file.github?.token)
          : provider === 'webdav'
            ? Boolean(file.webdav?.password)
            : Boolean(file.s3?.secretAccessKey);
      status[provider] = env || stored;
    }
    return status;
  }

  getRoot() {
    return this.state.local.dir;
  }

  getConfigDir() {
    return this.configDir;
  }
}

export { validateDirectory };
