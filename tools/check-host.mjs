/**
 * Host-side checks for the notebook file layer, settings, and `/notebook` RPC
 * dispatch. Runs with only Node built-ins; the Client bundle is checked by
 * check-client.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { NotebookHost } from '../host/host.js';
import { SettingsStore } from '../host/settings.js';
import { NotebookStorage, contentVersion } from '../host/storage.js';
import { downloadFileName, fileManagerCommand, writeDownload } from '../host/downloads.js';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notebook-host-'));

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error?.code, code);
    return true;
  });
}

try {
  // --- settings -----------------------------------------------------------
  const settings = new SettingsStore({ dshHome: temporary });
  const initial = await settings.load();
  assert.equal(initial.local.dir, path.join(temporary, 'notebook', 'notes'));
  assert.equal(initial.sync.provider, 'off');

  const customRoot = path.join(temporary, 'custom-notes');
  const saved = await settings.write({ local: { dir: customRoot }, sync: { provider: 'off' } });
  assert.equal(saved.local.dir, customRoot);
  const settingsInfo = await fs.stat(path.join(temporary, 'notebook', 'settings.json'));
  assert.equal(settingsInfo.mode & 0o077, 0, 'settings file must not be group/world readable');
  const directoryCheck = await settings.dirValidate(customRoot);
  assert.equal(directoryCheck.ok, true);
  assert.equal(directoryCheck.exists, true);
  const missingCheck = await settings.dirValidate(path.join(temporary, 'not-created-yet'));
  assert.equal(missingCheck.ok, true);
  assert.equal(missingCheck.exists, false);
  const cloudTest = await settings.testProvider('github');
  assert.equal(cloudTest.ok, false);

  // Notes defaults: new installations use sensible defaults and writes clamp.
  assert.deepEqual(initial.notes, {
    defaultMode: 'wysiwyg',
    fontSize: 15,
    lineWidth: 780,
    lineWidthMode: 'auto',
    autosaveMs: 800,
    sort: 'updated-desc',
    template: '',
    aiModel: null,
  });
  const savedNotes = await settings.write({
    local: { dir: customRoot },
    sync: { provider: 'off' },
    notes: {
      defaultMode: 'markdown',
      fontSize: 99,
      lineWidth: 10,
      autosaveMs: 1,
      sort: 'title-asc',
      template: 'x'.repeat(25000),
      aiModel: { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high', ignored: 'x' },
    },
  });
  assert.equal(savedNotes.notes.defaultMode, 'markdown');
  assert.equal(savedNotes.notes.fontSize, 24);
  assert.equal(savedNotes.notes.lineWidth, 480);
  assert.equal(savedNotes.notes.lineWidthMode, 'custom');
  assert.equal(savedNotes.notes.autosaveMs, 300);
  assert.equal(savedNotes.notes.sort, 'title-asc');
  assert.equal(savedNotes.notes.template.length, 20000);
  assert.deepEqual(savedNotes.notes.aiModel, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' });
  const reloadedSettings = await new SettingsStore({ dshHome: temporary }).load();
  assert.deepEqual(reloadedSettings.notes, savedNotes.notes);
  // An incomplete model selection is ignored, while the rest of the note settings survive.
  const clearedNotes = await settings.write({
    local: { dir: customRoot },
    sync: { provider: 'off' },
    notes: { defaultMode: 'markdown', fontSize: 16, aiModel: { provider: '  ', model: 'deepseek-chat' } },
  });
  assert.equal(clearedNotes.notes.aiModel, null);
  assert.equal(clearedNotes.notes.defaultMode, 'markdown');
  assert.equal(clearedNotes.notes.fontSize, 16);
  assert.equal(settings.getNotes().aiModel, null);

  // Legacy line widths migrate to auto without flattening custom values:
  // 720 was the 1.4.0 code default, 780 was the value shown by its settings
  // UI. An explicit mode is respected, so a deliberately chosen 780 survives.
  const loadNotesFrom = async (tag, notes) => {
    const home = path.join(temporary, 'legacy-' + tag);
    await fs.mkdir(path.join(home, 'notebook'), { recursive: true });
    await fs.writeFile(path.join(home, 'notebook', 'settings.json'), JSON.stringify({ notes }));
    return (await new SettingsStore({ dshHome: home }).load()).notes;
  };
  assert.equal((await loadNotesFrom('720', { lineWidth: 720 })).lineWidthMode, 'auto');
  assert.equal((await loadNotesFrom('780', { lineWidth: 780 })).lineWidthMode, 'auto');
  const legacyCustom = await loadNotesFrom('900', { lineWidth: 900 });
  assert.equal(legacyCustom.lineWidthMode, 'custom');
  assert.equal(legacyCustom.lineWidth, 900);
  const explicitCustom = await loadNotesFrom('explicit-780', { lineWidth: 780, lineWidthMode: 'custom' });
  assert.equal(explicitCustom.lineWidthMode, 'custom');
  assert.equal(explicitCustom.lineWidth, 780);

  // --- storage ------------------------------------------------------------
  const storage = new NotebookStorage({ root: customRoot });
  await storage.init();
  const created = await storage.createNote(null, 'Hello');
  assert.equal(created.path, 'Hello.md');
  assert.equal(await fs.readFile(path.join(customRoot, 'Hello.md'), 'utf8'), '');
  assert.equal(created.version, contentVersion(''));

  const written = await storage.writeNote('Hello.md', '# Hello\n', created.version);
  assert.equal(written.version, contentVersion('# Hello\n'));
  const read = await storage.readNote('Hello.md');
  assert.equal(read.content, '# Hello\n');
  assert.equal(read.version, written.version);
  await expectCode(storage.writeNote('Hello.md', 'stale', created.version), 'notebook/conflict');

  const second = await storage.createNote(null, 'Hello');
  assert.equal(second.path, 'Hello (2).md');

  const folder = await storage.createFolder(null, 'Folder');
  assert.equal(folder.path, 'Folder');
  const nested = await storage.createNote('Folder', 'Nested');
  assert.equal(nested.path, 'Folder/Nested.md');
  const moved = await storage.moveNote('Hello.md', 'Folder');
  assert.equal(moved.path, 'Folder/Hello.md');
  const renamed = await storage.renameNote('Folder/Hello.md', 'Renamed');
  assert.equal(renamed.path, 'Folder/Renamed.md');

  const tree = await storage.tree();
  assert.deepEqual(tree.folders.map((entry) => entry.path), ['Folder']);
  assert.deepEqual(
    tree.notes.map((entry) => entry.path).sort(),
    ['Folder/Nested.md', 'Folder/Renamed.md', 'Hello (2).md'],
  );

  await expectCode(storage.deleteFolder('Folder', false), 'notebook/not-empty');
  await storage.deleteNote('Folder/Renamed.md');
  await storage.deleteFolder('Folder', true);
  assert.deepEqual((await storage.tree()).folders, []);

  await expectCode(storage.readNote('../outside.md'), 'notebook/invalid-path');
  await expectCode(storage.readNote('/etc/passwd'), 'notebook/invalid-path');
  await expectCode(storage.readNote('.hidden.md'), 'notebook/invalid-path');
  await expectCode(storage.readNote('note.txt'), 'notebook/invalid-path');

  const large = await storage.createNote(null, 'Large');
  await expectCode(storage.writeNote(large.path, 'a'.repeat(1024 * 1024 + 1)), 'notebook/too-large');

  const outside = path.join(temporary, 'outside');
  await fs.mkdir(outside, { recursive: true });
  await fs.writeFile(path.join(outside, 'secret.md'), '# secret');
  await fs.symlink(outside, path.join(customRoot, 'link'), 'dir');
  await expectCode(storage.readNote('link/secret.md'), 'notebook/invalid-path');

  const leftovers = (await fs.readdir(customRoot)).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(leftovers, []);

  // --- downloads -----------------------------------------------------------
  assert.equal(downloadFileName('a/b:c?'), 'a b c.md');
  assert.equal(downloadFileName('CON'), '_CON.md');
  assert.equal(downloadFileName(''), 'note.md');
  assert.equal(downloadFileName('Note', 1), 'Note (1).md');
  assert.deepEqual(fileManagerCommand('/tmp/Note.md', 'darwin'), { command: 'open', args: ['-R', '/tmp/Note.md'] });
  assert.deepEqual(fileManagerCommand('C:\\Users\\me\\Downloads\\Note.md', 'win32').command, 'explorer.exe');
  assert.equal(fileManagerCommand('/tmp/Note.md', 'linux').args[0], '/tmp');
  const downloads = path.join(temporary, 'Downloads');
  await fs.mkdir(downloads, { recursive: true });
  const firstDownload = await writeDownload({ title: 'Collision', content: 'first', directory: downloads });
  const secondDownload = await writeDownload({ title: 'Collision', content: 'second', directory: downloads });
  assert.equal(path.basename(firstDownload.path), 'Collision.md');
  assert.equal(path.basename(secondDownload.path), 'Collision (1).md');
  assert.equal(await fs.readFile(firstDownload.path, 'utf8'), 'first');
  assert.equal(await fs.readFile(secondDownload.path, 'utf8'), 'second');
  await assert.rejects(
    writeDownload({ title: 'Missing', content: 'x', directory: path.join(temporary, 'no-such-downloads') }),
    /does not exist/,
  );

  // --- host dispatch ------------------------------------------------------
  const host = new NotebookHost({
    dshHome: path.join(temporary, 'host-home'),
    version: 'test',
    downloadsDir: downloads,
  });
  const ping = await host.handle('ping', {});
  assert.equal(ping.ok, true);
  assert.equal(ping.value.pong, true);
  assert.equal(ping.value.version, 'test');

  const settingsRead = await host.handle('settings.read', {});
  assert.equal(settingsRead.ok, true);
  assert.equal(settingsRead.value.sync.provider, 'off');
  assert.equal(typeof settingsRead.value.secrets.github, 'boolean');

  const hostRoot = path.join(temporary, 'host-notes');
  const hostSaved = await host.handle('settings.write', { local: { dir: hostRoot }, sync: { provider: 'off' } });
  assert.equal(hostSaved.ok, true);
  assert.equal(hostSaved.value.local.dir, hostRoot);

  const hostCreated = await host.handle('note.create', { folder: null, title: 'RPC note' });
  assert.equal(hostCreated.ok, true);
  const hostNotePath = hostCreated.value.path;
  const hostWritten = await host.handle('note.write', { path: hostNotePath, content: 'body', baseVersion: hostCreated.value.version });
  assert.equal(hostWritten.ok, true);
  const hostRead = await host.handle('note.read', { path: hostNotePath });
  assert.equal(hostRead.value.content, 'body');
  const hostDownload = await host.handle('note.download', { path: hostNotePath });
  assert.equal(hostDownload.ok, true);
  assert.equal(hostDownload.value.path, path.join(downloads, 'RPC note.md'));
  assert.equal(await fs.readFile(hostDownload.value.path, 'utf8'), 'body');
  const hostDownloadAgain = await host.handle('note.download', { path: hostNotePath });
  assert.equal(hostDownloadAgain.value.path, path.join(downloads, 'RPC note (1).md'));
  const hostConflict = await host.handle('note.write', { path: hostNotePath, content: 'stale', baseVersion: 'bad' });
  assert.equal(hostConflict.ok, false);
  assert.equal(hostConflict.error.code, 'notebook/conflict');
  assert.equal(hostConflict.error.details.content, 'body');

  const hostTree = await host.handle('tree', {});
  assert.equal(hostTree.ok, true);
  assert.equal(hostTree.value.notes.length, 1);

  // Saving settings while sync is enabled starts auto-pull and syncs once
  // immediately; turning sync off stops the timer. Use a stub so no network
  // or real provider is involved.
  const realSync = host.sync;
  const syncCalls = [];
  host.sync = {
    setRoot(value) {
      syncCalls.push('setRoot:' + value);
    },
    startAutoPull() {
      syncCalls.push('startAutoPull');
    },
    stopAutoPull() {
      syncCalls.push('stopAutoPull');
    },
    now(direction) {
      syncCalls.push('now:' + direction);
      return Promise.resolve({ pushed: 0, pulled: 0, conflicts: 0, errors: [] });
    },
  };
  const syncRoot = path.join(temporary, 'sync-notes');
  const syncPayload = {
    local: { dir: syncRoot },
    sync: { provider: 'github', github: { owner: 'owner', repo: 'repo', branch: 'main', path: '' } },
  };
  const hostSyncEnabled = await host.handle('settings.write', syncPayload);
  assert.equal(hostSyncEnabled.ok, true);
  assert.equal(hostSyncEnabled.value.sync.provider, 'github');
  assert.deepEqual(syncCalls, ['setRoot:' + syncRoot, 'startAutoPull', 'now:both']);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const hostSyncSavedAgain = await host.handle('settings.write', syncPayload);
  assert.equal(hostSyncSavedAgain.ok, true);
  assert.equal(syncCalls.at(-1), 'now:both', 'saving settings while sync is enabled syncs again');
  assert.equal(syncCalls.filter((call) => call === 'now:both').length, 2);

  const hostSyncDisabled = await host.handle('settings.write', {
    local: { dir: syncRoot },
    sync: { provider: 'off' },
  });
  assert.equal(hostSyncDisabled.ok, true);
  assert.equal(syncCalls.at(-1), 'stopAutoPull');
  host.sync = realSync;

  const unknown = await host.handle('no.such.endpoint', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'notebook/not-found');

  console.log('check-host: ok (settings, storage, path safety, conflicts, RPC dispatch)');
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
