/** Save exported notes into the OS Downloads folder without overwriting files. */
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { NotebookError } from './errors.js';

const INVALID_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const MAX_BASE_LENGTH = 80;

/** The real per-user downloads directory (never hard-code a home path). */
export function downloadsDirectory(home = os.homedir()) {
  return path.join(home, 'Downloads');
}

/** Turn a note title into a filename without path separators or reserved names. */
export function safeDownloadBaseName(title) {
  let base = String(title ?? '')
    .normalize('NFC')
    .replace(INVALID_FILE_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (WINDOWS_RESERVED.test(base)) base = '_' + base;
  const characters = Array.from(base);
  if (characters.length > MAX_BASE_LENGTH) base = characters.slice(0, MAX_BASE_LENGTH).join('');
  base = base.trim().replace(/[. ]+$/g, '');
  return base === '' ? 'note' : base;
}

/** `Title.md`, `Title (1).md`, ... for an existing-name index. */
export function downloadFileName(title, index = 0) {
  return safeDownloadBaseName(title) + (index > 0 ? ` (${index})` : '') + '.md';
}

function failed(message) {
  return new NotebookError('notebook/download-failed', message);
}

/**
 * Write `content` into the Downloads folder. The folder itself is not
 * created: a missing or read-only folder is an error the user needs to see.
 */
export async function writeDownload({ title, content, directory = downloadsDirectory() }) {
  let info;
  try {
    info = await fs.stat(directory);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw failed(`Downloads folder does not exist: ${directory}`);
    }
    throw failed(`Cannot access Downloads folder ${directory}: ${error?.message || String(error)}`);
  }
  if (!info.isDirectory()) throw failed(`Downloads path is not a folder: ${directory}`);
  try {
    await fs.access(directory, fsConstants.W_OK);
  } catch {
    throw failed(`Downloads folder is not writable: ${directory}`);
  }

  for (let index = 0; index < 1000; index += 1) {
    const file = path.join(directory, downloadFileName(title, index));
    try {
      await fs.writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
      return { path: file };
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      throw failed(`Could not save to ${file}: ${error?.message || String(error)}`);
    }
  }
  throw failed(`Could not find a free filename in ${directory}`);
}

/** Command line that reveals a file in the platform file manager. */
export function fileManagerCommand(file, platform = process.platform) {
  if (platform === 'darwin') return { command: 'open', args: ['-R', file] };
  if (platform === 'win32') return { command: 'explorer.exe', args: [`/select,${file}`] };
  return { command: 'xdg-open', args: [path.dirname(file)] };
}

/** Open the folder containing `file` and select it where the platform allows. */
export async function revealInFileManager(file, options = {}) {
  const platform = options.platform ?? process.platform;
  const spawnImpl = options.spawnImpl ?? spawn;
  const { command, args } = fileManagerCommand(file, platform);
  await new Promise((resolve, reject) => {
    let settled = false;
    const child = spawnImpl(command, args, { detached: true, stdio: 'ignore' });
    if (typeof child?.once === 'function') {
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        reject(failed(`Could not open the file manager: ${error?.message || String(error)}`));
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        if (typeof child.unref === 'function') child.unref();
        resolve({ ok: true });
      });
    } else if (typeof child?.then === 'function') {
      child.then(() => resolve({ ok: true }), (error) => reject(failed(`Could not open the file manager: ${error?.message || String(error)}`)));
    } else {
      resolve({ ok: true });
    }
  });
  return { ok: true };
}
