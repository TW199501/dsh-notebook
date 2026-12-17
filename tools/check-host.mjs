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
    lineWidth: 720,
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

  // --- host dispatch ------------------------------------------------------
  const host = new NotebookHost({ dshHome: path.join(temporary, 'host-home'), version: 'test' });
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
  const hostConflict = await host.handle('note.write', { path: hostNotePath, content: 'stale', baseVersion: 'bad' });
  assert.equal(hostConflict.ok, false);
  assert.equal(hostConflict.error.code, 'notebook/conflict');
  assert.equal(hostConflict.error.details.content, 'body');

  const hostTree = await host.handle('tree', {});
  assert.equal(hostTree.ok, true);
  assert.equal(hostTree.value.notes.length, 1);

  const unknown = await host.handle('no.such.endpoint', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'notebook/not-found');

  console.log('check-host: ok (settings, storage, path safety, conflicts, RPC dispatch)');
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
