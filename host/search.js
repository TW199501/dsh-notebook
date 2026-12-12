/** Notebook search: ripgrep (L1) and an optional rebuildable SQLite FTS index (L2). */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NotebookError } from './errors.js';

const INDEX_VERSION = 1;
const MAX_QUERY_LENGTH = 200;

function hashContent(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 32);
}

function noteTitle(relative) {
  return relative.slice(relative.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

export class SearchManager {
  /** @param {{ settings: import('./settings.js').SettingsStore, root: string }} options */
  constructor(options) {
    this.settings = options.settings;
    this.root = options.root;
    this.building = false;
    this.lastError = null;
    this.stale = false;
    this.timer = null;
  }

  setRoot(root) {
    this.root = root;
    this.stale = true;
  }

  config() {
    return this.settings.state.search ?? { mode: 'auto', maxResults: 50, indexDir: '.index' };
  }

  indexDir() {
    const configured = String(this.config().indexDir || '.index').replace(/^\/+|\/+$/g, '');
    return path.join(this.root, configured);
  }

  indexFile() {
    return path.join(this.indexDir(), 'search.sqlite');
  }

  async sqliteAvailable() {
    try {
      const module = await import('node:sqlite');
      return typeof module.DatabaseSync === 'function';
    } catch {
      return false;
    }
  }

  async noteFiles() {
    const files = [];
    const walk = async (absolute) => {
      const entries = await fs.readdir(absolute, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const child = path.join(absolute, entry.name);
        if (entry.isDirectory()) {
          await walk(child);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          files.push(path.relative(this.root, child).split(path.sep).join('/'));
        }
      }
    };
    await walk(this.root);
    return files;
  }

  async openIndex() {
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(this.indexFile());
  }

  async readMeta(db) {
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'built_at'").get();
      const count = db.prepare("SELECT value FROM meta WHERE key = 'count'").get();
      return { builtAt: row?.value ?? null, count: Number(count?.value) || 0 };
    } catch {
      return { builtAt: null, count: 0 };
    }
  }

  async status() {
    const mode = String(this.config().mode || 'auto');
    const sqlite = await this.sqliteAvailable();
    let notes = 0;
    let builtAt = null;
    try {
      const db = await this.openIndex();
      try {
        const meta = await this.readMeta(db);
        notes = meta.count;
        builtAt = meta.builtAt;
      } finally {
        db.close();
      }
    } catch {
      /* no index yet */
    }
    const effective = mode === 'auto' ? (sqlite && notes > 2000 && builtAt !== null ? 'fts' : 'ripgrep') : mode;
    return {
      mode: effective,
      configured: mode,
      notes,
      builtAt,
      building: this.building,
      stale: this.stale,
      sqlite,
      lastError: this.lastError,
    };
  }

  /**
   * Build the index once on startup when SQLite is available and the index is
   * missing. Small notebooks keep ripgrep until the index is ready; large ones
   * (auto mode, > 2,000 notes) switch to FTS as soon as it is built.
   */
  async startupRebuild() {
    if (this.config().mode === 'off') return;
    if (!(await this.sqliteAvailable())) return;
    const status = await this.status();
    if (status.builtAt !== null || status.building) return;
    await this.rebuild();
  }

  async rebuild() {
    if (this.building) return { ok: true, building: true };
    this.building = true;
    this.lastError = null;
    const run = async () => {
      try {
        await this.build();
        this.stale = false;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.stale = true;
      } finally {
        this.building = false;
      }
    };
    void run();
    return { ok: true, building: true };
  }

  async build() {
    const sqlite = await this.sqliteAvailable();
    if (!sqlite) throw new NotebookError('notebook/io', 'SQLite is not available in this runtime');
    await fs.mkdir(this.indexDir(), { recursive: true });
    const tmp = `${this.indexFile()}.tmp-${process.pid}-${Date.now()}`;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(tmp);
    try {
      db.exec('PRAGMA journal_mode = DELETE');
      db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)');
      db.exec('CREATE TABLE notes(path TEXT PRIMARY KEY, title TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL)');
      db.exec("CREATE VIRTUAL TABLE notes_fts USING fts5(path UNINDEXED, title, body, tokenize='trigram')");
      const files = await this.noteFiles();
      const insertNote = db.prepare('INSERT OR REPLACE INTO notes(path,title,mtime,size,hash) VALUES(?,?,?,?,?)');
      const insertFts = db.prepare('INSERT INTO notes_fts(path,title,body) VALUES(?,?,?)');
      db.exec('BEGIN');
      for (const relative of files) {
        const absolute = path.join(this.root, ...relative.split('/'));
        const [content, info] = await Promise.all([fs.readFile(absolute, 'utf8'), fs.stat(absolute)]);
        insertNote.run(relative, noteTitle(relative), Math.round(info.mtimeMs), info.size, hashContent(content));
        insertFts.run(relative, noteTitle(relative), content);
      }
      db.exec('COMMIT');
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)").run(String(INDEX_VERSION));
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('built_at',?)").run(new Date().toISOString());
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('count',?)").run(String(files.length));
      db.close();
      await fs.rename(tmp, this.indexFile());
    } catch (error) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async updateNote(relative) {
    if (this.building) return;
    try {
      const db = await this.openIndex();
      try {
        const absolute = path.join(this.root, ...relative.split('/'));
        const content = await fs.readFile(absolute, 'utf8');
        const info = await fs.stat(absolute);
        db.prepare('DELETE FROM notes_fts WHERE path = ?').run(relative);
        db.prepare('DELETE FROM notes WHERE path = ?').run(relative);
        db.prepare('INSERT OR REPLACE INTO notes(path,title,mtime,size,hash) VALUES(?,?,?,?,?)').run(
          relative, noteTitle(relative), Math.round(info.mtimeMs), info.size, hashContent(content),
        );
        db.prepare('INSERT INTO notes_fts(path,title,body) VALUES(?,?,?)').run(relative, noteTitle(relative), content);
        const count = db.prepare('SELECT COUNT(*) AS count FROM notes').get();
        db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('count',?)").run(String(count?.count ?? 0));
      } finally {
        db.close();
      }
    } catch {
      this.stale = true;
    }
  }

  async removeNote(relative) {
    try {
      const db = await this.openIndex();
      try {
        db.prepare('DELETE FROM notes_fts WHERE path = ?').run(relative);
        db.prepare('DELETE FROM notes WHERE path = ?').run(relative);
      } finally {
        db.close();
      }
    } catch {
      this.stale = true;
    }
  }

  noteChanged(relative) {
    if (this.stale || this.building) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.updateNote(relative).catch(() => {
        this.stale = true;
      });
    }, 500);
    this.timer.unref?.();
  }

  noteRemoved(relative) {
    this.removeNote(relative).catch(() => {
      this.stale = true;
    });
  }

  async search(query, limit = 50, offset = 0) {
    const text = String(query || '').slice(0, MAX_QUERY_LENGTH).trim();
    if (text === '') return { hits: [], total: 0, mode: 'none' };
    const mode = String(this.config().mode || 'auto');
    const max = Math.min(200, Math.max(1, Number(limit) || 50));
    const start = Math.max(0, Number(offset) || 0);
    if (mode === 'off') return { hits: [], total: 0, mode: 'off' };
    let useFts = mode === 'fts';
    if (mode === 'auto') {
      const status = await this.status();
      useFts = status.sqlite === true && status.notes > 2000 && status.builtAt !== null;
    }
    if (useFts) {
      try {
        const fts = await this.searchFts(text, max, start);
        if (fts !== null) return fts;
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
      }
    }
    try {
      return await this.searchRipgrep(text, max, start);
    } catch (error) {
      if (error instanceof NotebookError && String(error.message).includes('ripgrep is unavailable')) {
        return this.searchScan(text, max, start);
      }
      throw error;
    }
  }

  async searchFts(query, limit, offset) {
    if (query.length < 3) return null;
    if (!(await this.sqliteAvailable())) return null;
    const db = await this.openIndex();
    try {
      const meta = await this.readMeta(db);
      if (meta.builtAt === null) return null;
      const match = `"${query.replace(/"/g, '""')}"`;
      const totalRow = db.prepare('SELECT COUNT(*) AS count FROM notes_fts WHERE notes_fts MATCH ?').get(match);
      const rows = db
        .prepare('SELECT path, title, snippet(notes_fts, 2, \'\', \'\', \'…\', 12) AS snippet FROM notes_fts WHERE notes_fts MATCH ? ORDER BY rank LIMIT ? OFFSET ?')
        .all(match, limit, offset);
      return {
        hits: rows.map((row) => ({
          path: row.path,
          title: row.title,
          snippet: row.snippet,
        })),
        total: Number(totalRow?.count) || 0,
        mode: 'fts',
      };
    } catch {
      return null;
    } finally {
      db.close();
    }
  }

  async searchScan(query, limit, offset) {
    const files = await this.noteFiles();
    const hits = [];
    for (const relative of files) {
      let content;
      try {
        content = await fs.readFile(path.join(this.root, ...relative.split('/')), 'utf8');
      } catch {
        continue;
      }
      const index = content.indexOf(query);
      if (index === -1) continue;
      const start = Math.max(0, content.lastIndexOf('\n', index) + 1);
      const end = content.indexOf('\n', index);
      const snippet = content.slice(start, end === -1 ? Math.min(content.length, start + 200) : end).trim();
      hits.push({ path: relative, title: noteTitle(relative), snippet });
    }
    return { hits: hits.slice(offset, offset + limit), total: hits.length, mode: 'scan' };
  }

  searchRipgrep(query, limit, offset) {
    return new Promise((resolve, reject) => {
      const args = [
        '--json',
        '--fixed-strings',
        '--glob', '*.md',
        '--glob', '!**/.*/**',
        '--', query, '.',
      ];
      const child = spawn('rg', args, { cwd: this.root, stdio: ['ignore', 'pipe', 'pipe'] });
      let buffer = '';
      let stderr = '';
      const byPath = new Map();
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let index;
        while ((index = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim() === '') continue;
          try {
            const event = JSON.parse(line);
            if (event.type !== 'match') continue;
            const file = event.data?.path?.text;
            const lineNumber = event.data?.line_number;
            const text = event.data?.lines?.text ?? '';
            if (typeof file !== 'string' || file.includes('/.')) continue;
            const relative = file.replace(/^\.\//, '');
            if (!byPath.has(relative)) {
              byPath.set(relative, { path: relative, title: noteTitle(relative), snippet: text.trim(), line: lineNumber });
            }
          } catch {
            /* ignore malformed event */
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => reject(new NotebookError('notebook/io', `ripgrep is unavailable: ${error.message}`)));
      child.on('close', (code) => {
        if (code !== 0 && code !== 1) {
          reject(new NotebookError('notebook/io', stderr.trim() || `ripgrep exited with ${code}`));
          return;
        }
        const hits = Array.from(byPath.values());
        resolve({
          hits: hits.slice(offset, offset + limit),
          total: hits.length,
          mode: 'ripgrep',
        });
      });
    });
  }

  async dispose() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
