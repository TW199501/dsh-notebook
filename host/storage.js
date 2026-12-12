/** File-system storage for the notebook root: folders are directories, notes are `.md` files. */
import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NotebookError, invalidPath, ioError, notFound } from './errors.js';
import {
  assertFolderPath,
  assertNotePath,
  expandHome,
  nameKey,
  normalizeRelative,
  noteFolder,
  noteTitle,
  resolveInside,
  sanitizeTitle,
  uniqueSiblingName,
} from './paths.js';

const MAX_NOTE_BYTES = 1024 * 1024;
const MAX_NOTES = 10000;

/** SHA-256 of the UTF-8 content; the optimistic-concurrency version. */
export function contentVersion(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function tooLarge(size) {
  return new NotebookError('notebook/too-large', 'Note is larger than 1 MiB', { size, limit: MAX_NOTE_BYTES });
}

/** In-memory serialization of structural changes and per-note writes. */
class Locks {
  constructor() {
    this.queues = new Map();
  }

  async run(key, action) {
    const previous = this.queues.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => gate);
    this.queues.set(key, queued);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (this.queues.get(key) === queued) this.queues.delete(key);
    }
  }
}

export class NotebookStorage {
  /**
   * @param {{ root: string, maxNoteBytes?: number }} options
   */
  constructor(options) {
    if (typeof options?.root !== 'string' || options.root.trim() === '') {
      throw ioError('Notebook root is not configured');
    }
    this.root = path.resolve(expandHome(options.root));
    this.maxNoteBytes = options.maxNoteBytes ?? MAX_NOTE_BYTES;
    this.maxNotes = MAX_NOTES;
    this.locks = new Locks();
  }

  async init() {
    await fs.mkdir(this.root, { recursive: true });
    const info = await fs.stat(this.root);
    if (!info.isDirectory()) throw ioError('Notebook root is not a directory', { root: this.root });
    return this;
  }

  getRoot() {
    return this.root;
  }

  async setRoot(root) {
    this.root = path.resolve(expandHome(root));
    await this.init();
  }

  async withStructure(action) {
    return this.locks.run('__structure__', action);
  }

  /** @param {string} relative */
  async resolveDir(relative) {
    const normalized = normalizeRelative(relative);
    const absolute = await resolveInside(this.root, normalized, { mustExist: true });
    let info;
    try {
      info = await fs.stat(absolute);
    } catch (error) {
      if (error?.code === 'ENOENT') throw notFound('Folder not found');
      throw error;
    }
    if (!info.isDirectory()) throw invalidPath('Not a folder');
    return absolute;
  }

  async listDir(absolute) {
    try {
      return await fs.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') throw notFound('Folder not found');
      throw error;
    }
  }

  async atomicWrite(absolute, content) {
    const directory = path.dirname(absolute);
    const name = path.basename(absolute);
    const temporary = path.join(
      directory,
      `.${name}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
    );
    try {
      await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o644 });
      await fs.rename(temporary, absolute);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async noteStems(absoluteDir) {
    const entries = await this.listDir(absoluteDir);
    return entries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && /\.md$/i.test(entry.name))
      .map((entry) => entry.name.slice(0, -3));
  }

  async folderNames(absoluteDir) {
    const entries = await this.listDir(absoluteDir);
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name);
  }

  /** Recursively list the tree; dot-prefixed entries and temp files are private. */
  async tree() {
    const rootReal = await fs.realpath(this.root);
    const folders = [];
    const notes = [];

    const walk = async (absoluteDir, relativeDir) => {
      const entries = await this.listDir(absoluteDir);
      entries.sort((left, right) => left.name.localeCompare(right.name, 'en', { sensitivity: 'base' }));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbsolute = path.join(absoluteDir, entry.name);
        const childRelative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          folders.push({ path: childRelative });
          await walk(childAbsolute, childRelative);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          let info;
          try {
            info = await fs.stat(childAbsolute);
          } catch (error) {
            if (error?.code === 'ENOENT') continue;
            throw error;
          }
          notes.push({
            path: childRelative,
            folder: relativeDir === '' ? null : relativeDir,
            title: entry.name.slice(0, -3),
            updatedAt: Math.round(info.mtimeMs),
            bytes: info.size,
          });
          if (notes.length > this.maxNotes) {
            throw new NotebookError('notebook/too-many', 'Too many notes in the notebook root', {
              limit: this.maxNotes,
            });
          }
        }
      }
    };

    await walk(rootReal, '');
    folders.sort((left, right) => left.path.localeCompare(right.path, 'en', { sensitivity: 'base' }));
    notes.sort((left, right) => right.updatedAt - left.updatedAt);
    return { folders, notes };
  }

  /** @param {string} relative */
  async readNote(relative) {
    const normalized = assertNotePath(relative);
    const absolute = await resolveInside(this.root, normalized, { mustExist: true });
    let info;
    try {
      info = await fs.stat(absolute);
    } catch (error) {
      if (error?.code === 'ENOENT') throw notFound('Note not found');
      throw error;
    }
    if (!info.isFile()) throw notFound('Note not found');
    if (info.size > this.maxNoteBytes) throw tooLarge(info.size);
    const content = await fs.readFile(absolute, 'utf8');
    return { path: normalized, content, updatedAt: Math.round(info.mtimeMs), version: contentVersion(content) };
  }

  /**
   * Write an existing note. `baseVersion` enables optimistic concurrency and
   * returns the current content on conflict.
   * @param {string} relative
   * @param {string} content
   * @param {string | null | undefined} baseVersion
   */
  async writeNote(relative, content, baseVersion) {
    const normalized = assertNotePath(relative);
    if (typeof content !== 'string') throw invalidPath('Note content must be a string');
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > this.maxNoteBytes) throw tooLarge(bytes);

    return this.locks.run(`note:${normalized}`, async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      let current = null;
      let updatedAt = null;
      try {
        const info = await fs.stat(absolute);
        if (!info.isFile()) throw notFound('Note not found');
        if (info.size > this.maxNoteBytes) throw tooLarge(info.size);
        current = await fs.readFile(absolute, 'utf8');
        updatedAt = Math.round(info.mtimeMs);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      const currentVersion = current === null ? null : contentVersion(current);
      if (baseVersion !== undefined && baseVersion !== currentVersion) {
        throw new NotebookError('notebook/conflict', 'Note changed on disk', {
          path: normalized,
          content: current ?? '',
          updatedAt,
          version: currentVersion,
        });
      }
      if (current === null) throw notFound('Note not found');
      if (current === content) {
        return { path: normalized, updatedAt, version: currentVersion };
      }
      try {
        await this.atomicWrite(absolute, content);
      } catch (error) {
        throw ioError('Could not write the note', { cause: String(error?.message || error) });
      }
      const info = await fs.stat(absolute);
      return { path: normalized, updatedAt: Math.round(info.mtimeMs), version: contentVersion(content) };
    });
  }

  /**
   * Create an empty note in a folder, resolving title collisions with ` (2)`.
   * @param {string | null} folder
   * @param {string} title
   */
  async createNote(folder, title) {
    const folderRelative = normalizeRelative(folder ?? '');
    return this.withStructure(async () => {
      const absoluteDir = await this.resolveDir(folderRelative);
      const base = sanitizeTitle(title, 'Untitled note').replace(/\.md$/i, '').trim() || 'Untitled note';
      const stems = await this.noteStems(absoluteDir);
      const name = uniqueSiblingName(stems, base, '.md');
      const relative = folderRelative === '' ? name : `${folderRelative}/${name}`;
      const absolute = path.join(absoluteDir, name);
      try {
        await this.atomicWrite(absolute, '');
      } catch (error) {
        throw ioError('Could not create the note', { cause: String(error?.message || error) });
      }
      const info = await fs.stat(absolute);
      return { path: relative, updatedAt: Math.round(info.mtimeMs), version: contentVersion('') };
    });
  }

  /** @param {string} relative @param {string} title */
  async renameNote(relative, title) {
    const normalized = assertNotePath(relative);
    return this.withStructure(async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      const info = await fs.stat(absolute);
      if (!info.isFile()) throw notFound('Note not found');
      const currentStem = path.basename(absolute, '.md');
      const base = sanitizeTitle(title, currentStem).replace(/\.md$/i, '').trim() || currentStem;
      if (nameKey(base) === nameKey(currentStem)) return { path: normalized };
      const absoluteDir = path.dirname(absolute);
      const stems = (await this.noteStems(absoluteDir)).filter((stem) => nameKey(stem) !== nameKey(currentStem));
      const name = uniqueSiblingName(stems, base, '.md');
      const folderRelative = noteFolder(normalized);
      const nextRelative = folderRelative === null ? name : `${folderRelative}/${name}`;
      try {
        await fs.rename(absolute, path.join(absoluteDir, name));
      } catch (error) {
        throw ioError('Could not rename the note', { cause: String(error?.message || error) });
      }
      return { path: nextRelative };
    });
  }

  /** @param {string} relative @param {string | null} folder */
  async moveNote(relative, folder) {
    const normalized = assertNotePath(relative);
    const folderRelative = normalizeRelative(folder ?? '');
    if (noteFolder(normalized) === (folderRelative === '' ? null : folderRelative)) {
      return { path: normalized };
    }
    return this.withStructure(async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      const info = await fs.stat(absolute);
      if (!info.isFile()) throw notFound('Note not found');
      const targetDir = await this.resolveDir(folderRelative);
      const currentStem = path.basename(absolute, '.md');
      const stems = (await this.noteStems(targetDir)).filter((stem) => nameKey(stem) !== nameKey(currentStem));
      const name = uniqueSiblingName(stems, currentStem, '.md');
      const nextRelative = folderRelative === '' ? name : `${folderRelative}/${name}`;
      try {
        await fs.rename(absolute, path.join(targetDir, name));
      } catch (error) {
        throw ioError('Could not move the note', { cause: String(error?.message || error) });
      }
      return { path: nextRelative };
    });
  }

  /** @param {string} relative */
  async deleteNote(relative) {
    const normalized = assertNotePath(relative);
    return this.withStructure(async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      try {
        await fs.unlink(absolute);
      } catch (error) {
        if (error?.code === 'ENOENT') throw notFound('Note not found');
        throw ioError('Could not delete the note', { cause: String(error?.message || error) });
      }
      return {};
    });
  }

  /** @param {string | null} parent @param {string} name */
  async createFolder(parent, name) {
    const parentRelative = normalizeRelative(parent ?? '');
    return this.withStructure(async () => {
      const parentAbsolute = await this.resolveDir(parentRelative);
      const base = sanitizeTitle(name, 'New folder');
      const names = await this.folderNames(parentAbsolute);
      const folderName = uniqueSiblingName(names, base, '');
      const relative = parentRelative === '' ? folderName : `${parentRelative}/${folderName}`;
      try {
        await fs.mkdir(path.join(parentAbsolute, folderName));
      } catch (error) {
        throw ioError('Could not create the folder', { cause: String(error?.message || error) });
      }
      return { path: relative };
    });
  }

  /** @param {string} relative @param {string} name */
  async renameFolder(relative, name) {
    const normalized = assertFolderPath(relative);
    return this.withStructure(async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      const info = await fs.stat(absolute);
      if (!info.isDirectory()) throw notFound('Folder not found');
      const parentAbsolute = path.dirname(absolute);
      const currentName = path.basename(absolute);
      const base = sanitizeTitle(name, currentName);
      if (nameKey(base) === nameKey(currentName)) return { path: normalized };
      const names = (await this.folderNames(parentAbsolute)).filter((entry) => nameKey(entry) !== nameKey(currentName));
      const folderName = uniqueSiblingName(names, base, '');
      const parentRelative = noteFolder(normalized) ?? '';
      const nextRelative = parentRelative === '' ? folderName : `${parentRelative}/${folderName}`;
      try {
        await fs.rename(absolute, path.join(parentAbsolute, folderName));
      } catch (error) {
        throw ioError('Could not rename the folder', { cause: String(error?.message || error) });
      }
      return { path: nextRelative };
    });
  }

  /** @param {string} relative @param {boolean} recursive */
  async deleteFolder(relative, recursive) {
    const normalized = assertFolderPath(relative);
    return this.withStructure(async () => {
      const absolute = await resolveInside(this.root, normalized, { mustExist: true });
      const info = await fs.stat(absolute);
      if (!info.isDirectory()) throw notFound('Folder not found');
      const entries = await this.listDir(absolute);
      const visible = entries.filter((entry) => !entry.name.startsWith('.'));
      if (visible.length > 0 && recursive !== true) {
        throw new NotebookError('notebook/not-empty', 'Folder is not empty', { path: normalized });
      }
      try {
        if (recursive === true) await fs.rm(absolute, { recursive: true, force: false });
        else await fs.rmdir(absolute);
      } catch (error) {
        throw ioError('Could not delete the folder', { cause: String(error?.message || error) });
      }
      return {};
    });
  }

  /**
   * Validate a proposed root directory without creating it.
   * @param {string} directory
   */
  async validateDir(directory) {
    let absolute;
    try {
      absolute = path.resolve(expandHome(directory));
    } catch (error) {
      return { ok: false, exists: false, writable: false, reason: error.message };
    }
    let info;
    try {
      info = await fs.stat(absolute);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { ok: true, exists: false, writable: false, reason: 'Folder does not exist yet; it will be created on save.' };
      }
      return { ok: false, exists: false, writable: false, reason: error.message };
    }
    if (!info.isDirectory()) return { ok: false, exists: true, writable: false, reason: 'Path is not a directory.' };
    try {
      await fs.access(absolute, fsConstants.W_OK);
    } catch (error) {
      return { ok: false, exists: true, writable: false, reason: 'Folder is not writable.' };
    }
    return { ok: true, exists: true, writable: true, reason: null };
  }

  /**
   * Create the root when a settings save points at a new directory.
   * @param {string} directory
   */
  async ensureDir(directory) {
    const absolute = path.resolve(expandHome(directory));
    await fs.mkdir(absolute, { recursive: true });
    await this.validateDir(absolute);
    return absolute;
  }

  /** @param {string} relative */
  async folderTitle(relative) {
    return relative === '' ? 'Notebook' : relative.slice(relative.lastIndexOf('/') + 1);
  }
}

export { MAX_NOTE_BYTES, MAX_NOTES };
