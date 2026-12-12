/** Search checks: SQLite FTS build/incremental/corruption fallback and ripgrep. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SearchManager } from '../host/search.js';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notebook-search-'));
const root = path.join(temporary, 'notes');
await fs.mkdir(path.join(root, 'folder'), { recursive: true });
await fs.writeFile(path.join(root, 'a.md'), '# 中文標題\n今天天氣很好\nfoo bar baz\n', 'utf8');
await fs.writeFile(path.join(root, 'folder', 'b.md'), '# English\nhello world\n中文測試\n', 'utf8');

const settings = {
  state: { search: { mode: 'fts', maxResults: 50, indexDir: '.index' } },
};
const manager = new SearchManager({ settings, root });

async function waitBuilt(timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const status = await manager.status();
    if (status.building === false && status.builtAt !== null) return status;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('index did not build');
}

try {
  await manager.rebuild();
  let status = await waitBuilt();
  assert.equal(status.sqlite, true);
  assert.equal(status.notes, 2);

  let result = await manager.search('天氣很');
  assert.equal(result.mode, 'fts');
  assert.equal(result.hits.some((hit) => hit.path === 'a.md'), true);
  result = await manager.search('hello');
  assert.equal(result.hits.some((hit) => hit.path === 'folder/b.md'), true);

  await fs.writeFile(path.join(root, 'a.md'), '# 中文標題\n這是全新的內容\n', 'utf8');
  manager.noteChanged('a.md');
  await new Promise((resolve) => setTimeout(resolve, 800));
  result = await manager.search('全新的');
  assert.equal(result.hits.some((hit) => hit.path === 'a.md'), true);

  settings.state.search.mode = 'auto';
  result = await manager.search('hello');
  assert.ok(result.mode === 'ripgrep' || result.mode === 'scan');

  settings.state.search.mode = 'fts';
  const indexPath = path.join(root, '.index', 'search.sqlite');
  await fs.truncate(indexPath, 0);
  result = await manager.search('hello');
  assert.ok(result.mode === 'ripgrep' || result.mode === 'scan', 'corrupt index falls back to a scan');

  await manager.rebuild();
  await waitBuilt();
  result = await manager.search('hello');
  assert.equal(result.mode, 'fts', 'rebuild restores FTS');

  await fs.rm(path.join(root, 'folder', 'b.md'));
  manager.noteRemoved('folder/b.md');
  await new Promise((resolve) => setTimeout(resolve, 200));
  result = await manager.search('hello');
  assert.equal(result.hits.some((hit) => hit.path === 'folder/b.md'), false);

  console.log('check-search: ok (FTS build, CJK, incremental, corrupt fallback, ripgrep)');
} finally {
  await manager.dispose();
  await fs.rm(temporary, { recursive: true, force: true });
}
