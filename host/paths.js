/** Path normalization, safe resolution, and title sanitising for the notebook root. */
import path from 'node:path';
import fs from 'node:fs/promises';

import { invalidPath } from './errors.js';

/** Convert a platform relative path to the wire format (always `/`). */
export function toPosix(relative) {
  return relative.split(path.sep).join('/');
}

/**
 * Normalize a client-supplied relative path. Rejects absolute paths, `.`,
 * `..`, NUL bytes and dot-prefixed segments; dotfiles and `.sync` are private.
 * @param {unknown} input path from the RPC payload.
 * @param {{ allowEmpty?: boolean }} [options]
 * @returns {string} canonical relative path, `''` for the root.
 */
export function normalizeRelative(input, options = {}) {
  const { allowEmpty = true } = options;
  if (input === null || input === undefined) return '';
  if (typeof input !== 'string') throw invalidPath('Path must be a string');
  const raw = input.replace(/\\/g, '/');
  if (raw === '' || raw === '.') {
    if (allowEmpty) return '';
    throw invalidPath('A path is required');
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw invalidPath('Absolute paths are not allowed');
  if (raw.includes('\0')) throw invalidPath('NUL bytes are not allowed');
  const segments = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') throw invalidPath('Parent traversal is not allowed');
    if (segment.startsWith('.')) throw invalidPath('Dot-prefixed names are private');
    if (segment.length > 255) throw invalidPath('Path segment is too long');
    segments.push(segment);
  }
  const normalized = segments.join('/');
  if (normalized === '' && !allowEmpty) throw invalidPath('A path is required');
  return normalized;
}

/** Require a `.md` note path. */
export function assertNotePath(relative) {
  const normalized = normalizeRelative(relative, { allowEmpty: false });
  if (!normalized.toLowerCase().endsWith('.md')) throw invalidPath('Notes must end with .md');
  if (normalized.length <= 3) throw invalidPath('Note name is empty');
  return normalized;
}

/** Require a non-root folder path. */
export function assertFolderPath(relative) {
  return normalizeRelative(relative, { allowEmpty: false });
}

/** Sanitize a note title or folder name into one filesystem-safe segment. */
export function sanitizeTitle(input, fallback = 'Untitled') {
  let title = String(input ?? '').trim();
  title = title.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '-');
  title = title.replace(/\s+/g, ' ').trim();
  title = title.replace(/^\.+/, '').trim();
  title = title.slice(0, 120).trim();
  return title === '' ? fallback : title;
}

/** Display title for a canonical note path. */
export function noteTitle(relative) {
  const base = relative.slice(relative.lastIndexOf('/') + 1);
  return base.slice(0, -3);
}

/** Folder containing a canonical note path, or null at the root. */
export function noteFolder(relative) {
  const index = relative.lastIndexOf('/');
  return index === -1 ? null : relative.slice(0, index);
}

/** Case-insensitive comparison key used for collision checks. */
export function nameKey(name) {
  return name.toLowerCase();
}

/**
 * Build a unique sibling name: `Title`, `Title (2)`, ...
 * @param {Iterable<string>} existing sibling names without extension.
 * @param {string} base sanitized base name.
 * @param {string} extension e.g. `.md`.
 */
export function uniqueSiblingName(existing, base, extension) {
  const used = new Set(Array.from(existing, (name) => nameKey(name)));
  if (!used.has(nameKey(base))) return base + extension;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} (${index})`;
    if (!used.has(nameKey(candidate))) return candidate + extension;
  }
  throw invalidPath('Too many entries with the same name');
}

/**
 * Resolve a normalized relative path under the root and verify that the
 * resolved real path (including symlinks) stays inside the root.
 * @param {string} root absolute root, already created.
 * @param {string} relative canonical relative path (`''` means the root).
 * @param {{ mustExist?: boolean, forCreate?: boolean }} [options]
 */
export async function resolveInside(root, relative, options = {}) {
  const { mustExist = true, forCreate = false } = options;
  const rootReal = await fs.realpath(root);
  const absolute = path.resolve(rootReal, ...(relative === '' ? [] : relative.split('/')));
  if (absolute !== rootReal && !absolute.startsWith(rootReal + path.sep)) {
    throw invalidPath('Path escapes the notebook root');
  }
  if (relative === '') return rootReal;

  if (mustExist && !forCreate) {
    let real;
    try {
      real = await fs.realpath(absolute);
    } catch (error) {
      if (error?.code === 'ENOENT') return absolute;
      throw error;
    }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
      throw invalidPath('Path escapes the notebook root');
    }
    return real;
  }

  const parentRelative = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
  const parent = path.resolve(rootReal, ...(parentRelative === '' ? [] : parentRelative.split('/')));
  let parentReal;
  try {
    parentReal = await fs.realpath(parent);
  } catch (error) {
    if (error?.code === 'ENOENT') throw invalidPath('Parent folder does not exist');
    throw error;
  }
  if (parentReal !== rootReal && !parentReal.startsWith(rootReal + path.sep)) {
    throw invalidPath('Path escapes the notebook root');
  }
  const target = path.join(parentReal, relative.slice(relative.lastIndexOf('/') + 1));
  try {
    const info = await fs.lstat(target);
    if (info.isSymbolicLink()) throw invalidPath('Symbolic links are not notebook entries');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return target;
}

/** Expand a leading `~` and return an absolute path. */
export function expandHome(value) {
  if (typeof value !== 'string' || value.trim() === '') throw invalidPath('Folder path is empty');
  let expanded = value.trim();
  if (expanded === '~') expanded = process.env.HOME || process.env.USERPROFILE || expanded;
  else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) throw invalidPath('Cannot resolve the home directory');
    expanded = path.join(home, expanded.slice(2));
  }
  if (!path.isAbsolute(expanded)) throw invalidPath('Folder path must be absolute or start with ~');
  return path.normalize(expanded);
}
