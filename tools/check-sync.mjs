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

  // --- pull direction and the periodic auto-pull timer --------------------
  {
    const pullRoot = path.join(temporary, 'pull-notes');
    await fs.mkdir(pullRoot, { recursive: true });
    const pullRemote = new Map();
    const pullProvider = {
      name: 'fake',
      async test() {
        return { ok: true, detail: 'fake' };
      },
      async list() {
        return new Map(Array.from(pullRemote.entries()).map(([file, content]) => [
          file,
          { hash: hash(content), size: Buffer.byteLength(content), id: file },
        ]));
      },
      async read(file) {
        if (!pullRemote.has(file)) throw new NotebookError('notebook/not-found', `missing ${file}`);
        return pullRemote.get(file);
      },
      async write(file, content) {
        pullRemote.set(file, content);
        return { hash: hash(content), id: file };
      },
      async remove(file) {
        pullRemote.delete(file);
      },
    };
    const pullSettings = {
      state: { sync: { provider: 'fake', fake: {} } },
      secretValues: async () => ({}),
    };
    const pullManager = new SyncManager({
      settings: pullSettings,
      root: pullRoot,
      providerFactory: () => pullProvider,
      pullIntervalMs: 15,
    });
    const writePullLocal = (file, content) => fs.writeFile(path.join(pullRoot, file), content, 'utf8');
    const readPullLocal = (file) => fs.readFile(path.join(pullRoot, file), 'utf8');
    const exists = (file) => fs.access(path.join(pullRoot, file)).then(() => true, () => false);
    try {
      await writePullLocal('local.md', 'local v1\n');
      pullRemote.set('remote.md', 'remote v1\n');
      report = await pullManager.now('both');
      assert.equal(report.pushed, 1);
      assert.equal(report.pulled, 1);

      // A pull applies remote updates/additions but never pushes local edits.
      await writePullLocal('local.md', 'local v2\n');
      pullRemote.set('remote.md', 'remote v2\n');
      pullRemote.set('new.md', 'new remote\n');
      report = await pullManager.now('pull');
      assert.equal(report.pulled, 2, 'pull applies remote updates and additions');
      assert.equal(report.pushed, 0, 'pull never pushes local edits');
      assert.equal(await readPullLocal('remote.md'), 'remote v2\n');
      assert.equal(await readPullLocal('new.md'), 'new remote\n');
      assert.equal(await readPullLocal('local.md'), 'local v2\n');
      assert.equal(pullRemote.get('local.md'), 'local v1\n');

      // A remote deletion removes the local copy when it is unchanged.
      pullRemote.delete('new.md');
      report = await pullManager.now('pull');
      assert.equal(report.deletedLocal, 1, 'pull mirrors an unchanged remote deletion');
      assert.equal(await exists('new.md'), false);

      // A locally modified note survives a remote deletion during pull.
      await writePullLocal('remote.md', 'local edit\n');
      pullRemote.delete('remote.md');
      report = await pullManager.now('pull');
      assert.equal(report.deletedLocal, 0, 'pull keeps a locally modified note');
      assert.equal(await readPullLocal('remote.md'), 'local edit\n');

      // A local deletion must not propagate to the remote during a pull.
      await fs.rm(path.join(pullRoot, 'local.md'));
      report = await pullManager.now('pull');
      assert.equal(report.deletedRemote, 0);
      assert.equal(report.deletedLocal, 0);
      assert.equal(pullRemote.has('local.md'), true, 'pull keeps the remote copy of a locally deleted note');
      await assert.rejects(readPullLocal('local.md'));

      // Two-way sync still mirrors the local deletion as before.
      report = await pullManager.now('both');
      assert.equal(report.deletedRemote, 1);
      assert.equal(pullRemote.has('local.md'), false);

      // The timer pulls new remote notes on its interval.
      pullRemote.set('tick.md', 'tick\n');
      pullManager.startAutoPull();
      pullManager.startAutoPull();
      let ticked = false;
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        if (await exists('tick.md')) {
          ticked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(ticked, true, 'the auto-pull timer pulls remote additions');
      assert.equal(await readPullLocal('tick.md'), 'tick\n');

      pullManager.stopAutoPull();
      pullRemote.set('after-stop.md', 'after\n');
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(await exists('after-stop.md'), false, 'stopAutoPull stops further pulls');

      // Starting while sync is off does not schedule a timer.
      pullSettings.state.sync.provider = 'off';
      pullManager.startAutoPull();
      pullRemote.set('off.md', 'off\n');
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(await exists('off.md'), false, 'auto-pull is not started when sync is off');

      // Provider-loading failures are recorded for status even when they
      // happen before run()'s own error handling.
      const failingManager = new SyncManager({
        settings: { state: { sync: { provider: 'fake', fake: {} } }, secretValues: async () => ({}) },
        root: pullRoot,
        providerFactory: () => {
          throw new Error('provider load failed');
        },
      });
      try {
        await assert.rejects(failingManager.now('pull'), /provider load failed/);
        assert.equal((await failingManager.status()).lastError, 'provider load failed');
      } finally {
        failingManager.dispose();
      }
    } finally {
      pullManager.dispose();
    }
  }

  console.log('check-sync: ok (push, pull direction, conflict copy, deletions, state mode, auto-pull timer)');
} finally {
  manager.dispose();
  await fs.rm(temporary, { recursive: true, force: true });
}
