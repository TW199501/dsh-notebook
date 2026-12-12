/** Sync-core checks with an in-memory provider (no network). */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { NotebookError } from '../host/errors.js';
import { SyncManager } from '../host/sync.js';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notebook-sync-'));
const root = path.join(temporary, 'notes');
await fs.mkdir(root, { recursive: true });

const hash = (content) => crypto.createHash('sha256').update(content, 'utf8').digest('hex');
const remote = new Map();
const provider = {
  name: 'fake',
  async test() {
    return { ok: true, detail: 'fake' };
  },
  async list() {
    return new Map(Array.from(remote.entries()).map(([file, content]) => [
      file,
      { hash: hash(content), size: Buffer.byteLength(content), id: file },
    ]));
  },
  async read(file) {
    if (!remote.has(file)) throw new NotebookError('notebook/not-found', `missing ${file}`);
    return remote.get(file);
  },
  async write(file, content) {
    remote.set(file, content);
    return { hash: hash(content), id: file };
  },
  async remove(file) {
    remote.delete(file);
  },
};
const settings = {
  state: { sync: { provider: 'fake', fake: {} } },
  secretValues: async () => ({}),
};
const manager = new SyncManager({ settings, root, providerFactory: () => provider });
const local = async (file, content) => fs.writeFile(path.join(root, file), content, 'utf8');
const readLocal = (file) => fs.readFile(path.join(root, file), 'utf8');

try {
  await local('a.md', '# A\n');
  remote.set('b.md', '# B\n');
  let report = await manager.now('both');
  assert.equal(report.pushed, 1);
  assert.equal(report.pulled, 1);
  assert.equal(remote.get('a.md'), '# A\n');
  assert.equal(await readLocal('b.md'), '# B\n');

  report = await manager.now('both');
  assert.equal(report.pushed + report.pulled + report.deletedLocal + report.deletedRemote + report.conflicts, 0);

  await local('a.md', '# A2\n');
  remote.set('b.md', '# B2\n');
  report = await manager.now('both');
  assert.equal(report.pushed, 1);
  assert.equal(report.pulled, 1);
  assert.equal(remote.get('a.md'), '# A2\n');
  assert.equal(await readLocal('b.md'), '# B2\n');

  await local('a.md', '# A3\n');
  remote.set('a.md', '# remote A\n');
  report = await manager.now('both');
  assert.equal(report.conflicts, 1);
  assert.equal(await readLocal('a.md'), '# A3\n');
  assert.equal(remote.get('a.md'), '# A3\n');
  const conflicts = (await fs.readdir(root)).filter((name) => name.includes('.conflict-'));
  assert.equal(conflicts.length, 1);
  assert.equal(await readLocal(conflicts[0]), '# remote A\n');

  await fs.rm(path.join(root, 'a.md'));
  report = await manager.now('both');
  assert.equal(report.deletedRemote, 1);
  assert.equal(remote.has('a.md'), false);

  remote.delete('b.md');
  report = await manager.now('both');
  assert.equal(report.deletedLocal, 1);
  await assert.rejects(readLocal('b.md'));

  const stateFile = path.join(root, '.sync', 'state.json');
  const stateInfo = await fs.stat(stateFile);
  assert.equal(stateInfo.mode & 0o077, 0);
  const status = await manager.status();
  assert.equal(status.provider, 'fake');
  assert.equal(typeof status.pending, 'number');
  assert.equal(typeof status.lastSyncAt, 'string');

  console.log('check-sync: ok (push, pull, conflict copy, deletions, state mode)');
} finally {
  manager.dispose();
  await fs.rm(temporary, { recursive: true, force: true });
}
