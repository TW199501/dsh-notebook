/**
 * AI helper checks: prompt builders, Markdown clean-up, organisation-plan
 * validation and the protected tutor folder. Uses a fake `llm` service so no
 * network or model is required.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { NotebookHost } from '../host/host.js';
import {
  PROTECTED_FOLDERS,
  buildOptimizeMessages,
  isProtectedPath,
  normalizeOptimizedMarkdown,
  parseJsonLoose,
  validateOrganizePlan,
} from '../host/ai.js';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notebook-ai-'));
const calls = [];
let reply = '';

const fakeLlm = {
  listProviders: () => [
    { id: 'deepseek-account', name: 'DeepSeek Account' },
    { id: 'huggingface', name: 'huggingface' },
  ],
  async listModels(provider) {
    if (provider === 'deepseek-account') {
      return [
        {
          id: 'deepseek-chat',
          name: 'DeepSeek Chat',
          description: 'fast chat model',
          badge: { text: { en: '1214', 'zh-TW': '1214' }, tone: 'neutral' },
        },
      ];
    }
    if (provider === 'huggingface') return [{ id: 'hf-model', name: 'HF Model' }];
    return [];
  },
  async resolveModelInfo(provider, model) {
    if (provider === 'huggingface' && model === 'hf-model') {
      return {
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
          defaultEffort: 'high',
        },
      };
    }
    return {};
  },
  async *stream(options) {
    calls.push(options);
    yield { type: 'text-delta', index: 0, text: reply };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
};
const fakeDefaultModel = {
  currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' }),
};

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error?.code, code);
    return true;
  });
}

try {
  // --- pure helpers ---------------------------------------------------------
  assert.equal(isProtectedPath('學習問答'), true);
  assert.equal(isProtectedPath('學習問答/筆記.md'), true);
  assert.equal(isProtectedPath('學習問答2/筆記.md'), false);
  assert.equal(isProtectedPath('其他/學習問答.md'), false);
  assert.equal(isProtectedPath('../學習問答'), false);
  assert.deepEqual(PROTECTED_FOLDERS, ['學習問答']);

  assert.match(buildOptimizeMessages('proofread', 'T', 'body').user, /校對錯字/);
  assert.throws(() => buildOptimizeMessages('nope', 'T', 'body'), /Unknown AI action/);

  assert.equal(normalizeOptimizedMarkdown('```markdown\n# Title\n```'), '# Title');
  assert.equal(normalizeOptimizedMarkdown('\uFEFF# Title\r\n\r\n'), '# Title');
  assert.equal(normalizeOptimizedMarkdown('---\n# Title\n---', '# Title'), '# Title');
  assert.equal(normalizeOptimizedMarkdown('---\n# Title\n---', '---\nOriginal\n---'), '---\n# Title\n---');
  assert.ok(!/\n---\n/.test(buildOptimizeMessages('proofread', 'T', 'body').user), 'prompt boundaries are not --- delimiters');

  assert.deepEqual(parseJsonLoose('```json\n{"summary":"s","actions":[]}\n```'), { summary: 's', actions: [] });
  assert.deepEqual(parseJsonLoose('prefix {"actions":[1]} suffix'), { actions: [1] });

  // Plan validation strips protected / invalid / unsafe actions.
  const tree = {
    folders: [{ path: '學習問答' }, { path: '舊資料夾' }],
    notes: [{ path: '學習問答/筆記.md' }, { path: '舊資料夾/A.md' }, { path: 'B.md' }, { path: 'C.md' }],
  };
  const validated = validateOrganizePlan(
    {
      summary: '整理',
      actions: [
        { type: 'create-folder', path: '整理/技術' },
        { type: 'create-folder', path: '學習問答/不可' },
        { type: 'move-note', from: '舊資料夾/A.md', to: '整理/技術/A.md' },
        { type: 'move-note', from: '學習問答/筆記.md', to: '整理/筆記.md' },
        { type: 'move-note', from: 'B.md', to: '學習問答/B.md' },
        { type: 'rename-note', from: 'B.md', to: 'B 改名' },
        { type: 'move-note', from: '不存在.md', to: '整理/不存在.md' },
        { type: 'rename-note', from: '舊資料夾/A.md', to: '重複' },
        { type: 'move-note', from: 'C.md', to: '../逃脫.md' },
      ],
    },
    tree,
  );
  assert.deepEqual(validated.actions, [
    { type: 'create-folder', path: '整理' },
    { type: 'create-folder', path: '整理/技術' },
    { type: 'move-note', from: '舊資料夾/A.md', to: '整理/技術/A.md' },
    { type: 'rename-note', from: 'B.md', to: 'B 改名.md' },
  ]);
  assert.equal(validated.skipped.length, 6);
  assert.ok(validated.skipped.some((entry) => entry.reason === 'protected'));
  assert.ok(validated.skipped.some((entry) => entry.reason === 'duplicate'));
  assert.ok(validated.skipped.some((entry) => entry.reason === 'missing'));
  assert.ok(validated.skipped.some((entry) => /not allowed|absolute|traversal/i.test(entry.reason)));
  assert.equal(validated.summary, '整理');

  // --- NotebookHost AI endpoints -------------------------------------------
  const host = new NotebookHost({
    dshHome: temporary,
    version: '9.9.9',
    tiptapVersion: '3.35.2',
    services: { llm: () => fakeLlm, defaultModel: () => fakeDefaultModel },
  });
  await host.ensureSettings();
  const storage = await host.ensureStorage();
  await storage.createFolder(null, '學習問答');
  await storage.createNote('學習問答', 'Tutor note');
  await storage.createNote(null, 'Messy');
  await storage.createFolder(null, '舊資料夾');
  await storage.createNote('舊資料夾', 'A');
  await storage.createNote(null, 'B');

  const info = await host.aiInfo();
  assert.equal(info.available, true);
  assert.equal(info.model, 'deepseek-chat');
  assert.equal(info.provider, 'deepseek-account');
  assert.equal(info.modelLabel, 'deepseek-account/deepseek-chat');
  assert.equal(info.source, 'chat');
  assert.deepEqual(info.protectedFolders, ['學習問答']);

  // Available models mirror the chat composer: live providers, models, badges and reasoning metadata.
  const catalog = await host.aiCatalog();
  assert.deepEqual(catalog.groups.map((group) => group.id), ['deepseek-account', 'huggingface']);
  assert.deepEqual(catalog.groups[0].models[0], {
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    description: 'fast chat model',
    badge: { text: { en: '1214', 'zh-TW': '1214' }, tone: 'neutral' },
  });
  assert.deepEqual(catalog.groups[1].models[0], {
    id: 'hf-model',
    name: 'HF Model',
    reasoning: {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
      ],
      defaultEffort: 'high',
    },
  });
  assert.deepEqual(catalog.default, { provider: 'deepseek-account', model: 'deepseek-chat', reasoningEffort: 'high' });
  assert.deepEqual(catalog.failures, []);
  const catalogReply = await host.handle('ai.catalog', {});
  assert.equal(catalogReply.ok, true);
  assert.equal(catalogReply.value.groups.length, 2);

  // editor.status exposes the version metadata without hitting the network.
  const status = await host.handle('editor.status', {});
  assert.deepEqual(status.value, {
    version: '9.9.9',
    tiptap: '3.35.2',
    latestTiptap: null,
    updateAvailable: null,
    checkedAt: null,
  });

  // Optimise a normal note (fenced markdown output is unwrapped).
  reply = '```markdown\n# 已校正\n\n內容。\n```';
  const optimized = await host.aiOptimize({ path: 'Messy.md', action: 'proofread' });
  assert.equal(optimized.markdown, '# 已校正\n\n內容。');
  assert.equal(optimized.model, 'deepseek-account/deepseek-chat');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, 'deepseek-account');
  assert.equal(calls[0].model, 'deepseek-chat');
  assert.equal(calls[0].reasoningEffort, 'high');
  assert.equal(calls[0].messages[0].content[0].type, 'text');
  assert.match(calls[0].messages[0].content[0].text, /校對錯字/);
  assert.equal(await fs.readFile(path.join(temporary, 'notebook', 'notes', 'Messy.md'), 'utf8'), '', 'optimize must not write the note');
  // A model that wraps its answer in --- delimiters (old prompt echo) is cleaned up.
  reply = '---\n# 已校正二\n---';
  const cleaned = await host.aiOptimize({ path: 'Messy.md', action: 'proofread' });
  assert.equal(cleaned.markdown, '# 已校正二');
  // But real edge rules in the original note are preserved.
  await fs.writeFile(path.join(temporary, 'notebook', 'notes', 'Messy.md'), '---\n# ORIG\n---\n');
  await host.ensureStorage().then((s) => s.init());
  reply = '---\n# ORIG 2\n---';
  const kept = await host.aiOptimize({ path: 'Messy.md', action: 'proofread' });
  assert.equal(kept.markdown, '---\n# ORIG 2\n---');
  await fs.writeFile(path.join(temporary, 'notebook', 'notes', 'Messy.md'), '');

  // Protected folder is read-only for AI, and unknown actions are rejected.
  await expectCode(host.aiOptimize({ path: '學習問答/Tutor note.md', action: 'proofread' }), 'notebook/protected');
  await expectCode(host.aiOptimize({ path: 'Messy.md', action: 'nope' }), 'notebook/invalid-request');

  // A model pinned in Settings → Notes overrides the chat model (including its default effort).
  const currentSettings = await host.settings.read();
  await host.handle('settings.write', {
    local: currentSettings.local,
    sync: currentSettings.sync,
    search: currentSettings.search,
    notes: { ...currentSettings.notes, aiModel: { provider: 'huggingface', model: 'hf-model', reasoningEffort: 'high' } },
  });
  const pinnedInfo = await host.aiInfo();
  assert.equal(pinnedInfo.available, true);
  assert.equal(pinnedInfo.provider, 'huggingface');
  assert.equal(pinnedInfo.model, 'hf-model');
  assert.equal(pinnedInfo.reasoningEffort, 'high');
  assert.equal(pinnedInfo.source, 'note');
  reply = '---\n# 已固定模型\n---';
  const pinnedOptimized = await host.aiOptimize({ path: 'Messy.md', action: 'proofread' });
  assert.equal(pinnedOptimized.model, 'huggingface/hf-model');
  assert.equal(pinnedOptimized.markdown, '# 已固定模型');
  assert.equal(calls.at(-1).provider, 'huggingface');
  assert.equal(calls.at(-1).model, 'hf-model');
  assert.equal(calls.at(-1).reasoningEffort, 'high');
  // A pinned provider that is no longer registered falls back to the chat model.
  const pinnedSettings = await host.settings.read();
  await host.handle('settings.write', {
    local: pinnedSettings.local,
    sync: pinnedSettings.sync,
    search: pinnedSettings.search,
    notes: { ...pinnedSettings.notes, aiModel: { provider: 'removed-provider', model: 'gone' } },
  });
  const fallbackInfo = await host.aiInfo();
  assert.equal(fallbackInfo.available, true);
  assert.equal(fallbackInfo.provider, 'deepseek-account');
  assert.equal(fallbackInfo.model, 'deepseek-chat');
  assert.equal(fallbackInfo.source, 'chat');
  await host.handle('settings.write', {
    local: pinnedSettings.local,
    sync: pinnedSettings.sync,
    search: pinnedSettings.search,
    notes: { ...pinnedSettings.notes, aiModel: null },
  });

  // Organise: model tries to touch the protected folder; validation drops it.
  reply = JSON.stringify({
    summary: '把筆記分類',
    actions: [
      { type: 'create-folder', path: '整理/技術' },
      { type: 'move-note', from: '舊資料夾/A.md', to: '整理/技術/A.md' },
      { type: 'move-note', from: 'Messy.md', to: '整理/技術/Messy.md' },
      { type: 'rename-note', from: 'B.md', to: 'B 改名' },
      { type: 'move-note', from: '學習問答/Tutor note.md', to: '整理/Tutor note.md' },
    ],
  });
  const plan = await host.aiOrganize();
  assert.equal(plan.summary, '把筆記分類');
  assert.deepEqual(
    plan.actions,
    [
      { type: 'create-folder', path: '整理' },
      { type: 'create-folder', path: '整理/技術' },
      { type: 'move-note', from: '舊資料夾/A.md', to: '整理/技術/A.md' },
      { type: 'move-note', from: 'Messy.md', to: '整理/技術/Messy.md' },
      { type: 'rename-note', from: 'B.md', to: 'B 改名.md' },
    ],
  );
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].reason, 'protected');
  assert.match(calls.at(-1).messages[0].content[0].text, /學習問答（受保護，勿動）/);

  // Apply the validated plan; files move and the protected folder is untouched.
  const result = await host.aiApplyOrganize({ actions: plan.actions });
  assert.equal(result.errors.length, 0);
  assert.equal(result.skipped.length, 0);
  const root = path.join(temporary, 'notebook', 'notes');
  assert.equal(await fs.readFile(path.join(root, '整理', '技術', 'A.md'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(root, '整理', '技術', 'Messy.md'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(root, 'B 改名.md'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(root, '學習問答', 'Tutor note.md'), 'utf8'), '');
  assert.equal(await fs.readFile(path.join(root, '學習問答', 'Tutor note.md'), 'utf8').then(() => true), true);
  // Applying a protected action directly is filtered again.
  const protectedAttempt = await host.aiApplyOrganize({
    actions: [{ type: 'move-note', from: '學習問答/Tutor note.md', to: '整理/Tutor note.md' }],
  });
  assert.equal(protectedAttempt.skipped.length, 1);
  assert.equal(await fs.readFile(path.join(root, '學習問答', 'Tutor note.md'), 'utf8'), '');

  // Missing services → unavailable without throwing.
  const offline = new NotebookHost({ dshHome: path.join(temporary, 'other'), version: '1.0.0', tiptapVersion: '3.35.2' });
  assert.equal((await offline.aiInfo()).available, false);
  await expectCode(offline.aiCatalog(), 'notebook/ai-unavailable');
  await expectCode(offline.aiOptimize({ path: 'X.md', action: 'proofread' }), 'notebook/ai-unavailable');
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}

console.log('check-ai: ok (prompts, protected folder, plan validation, apply)');
