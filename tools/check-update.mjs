/**
 * Checks the TipTap update-workflow trigger: all three authentication paths
 * (gh, saved token, manual link), status polling, and the host RPC guard.
 * Everything runs against fakes; nothing is dispatched to GitHub here.
 */
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import {
  EditorUpdateDispatcher,
  editorWorkflowUrl,
  normalizeRunState,
} from '../host/editor-update.js';
import { NotebookHost } from '../host/host.js';

assert.equal(normalizeRunState('queued', null), 'queued');
assert.equal(normalizeRunState('in_progress', null), 'in_progress');
assert.equal(normalizeRunState('completed', 'success'), 'success');
assert.equal(normalizeRunState('completed', 'failure'), 'failure');
assert.equal(normalizeRunState('completed', 'cancelled'), 'failure');

// --- path 1: local gh CLI -------------------------------------------------
{
  let viewStatus = 'in_progress';
  const calls = [];
  const execFile = async (command, args) => {
    calls.push([command, ...args]);
    if (args[0] === 'auth') return { stdout: '', stderr: '' };
    if (args[0] === 'workflow' && args[1] === 'run') {
      return { stdout: 'https://github.com/TW199501/dsh-notebook/actions/runs/4242\n', stderr: '' };
    }
    if (args[0] === 'run' && args[1] === 'view') {
      return {
        stdout: JSON.stringify({
          status: viewStatus,
          conclusion: viewStatus === 'completed' ? 'success' : null,
          url: 'https://github.com/TW199501/dsh-notebook/actions/runs/4242',
        }),
        stderr: '',
      };
    }
    throw new Error(`unexpected gh args: ${args.join(' ')}`);
  };
  const dispatcher = new EditorUpdateDispatcher({
    execFile,
    getToken: async () => {
      throw new Error('token should not be consulted when gh works');
    },
  });
  const started = await dispatcher.dispatch({ currentVersion: '3.35.2', targetVersion: '3.35.3' });
  assert.equal(started.state, 'in_progress');
  assert.equal(started.auth, 'gh');
  assert.equal(started.runId, 4242);
  assert.equal(started.url, 'https://github.com/TW199501/dsh-notebook/actions/runs/4242');
  assert.equal(started.currentVersion, '3.35.2');
  assert.equal(started.targetVersion, '3.35.3');
  assert.ok(calls.some((call) => call.includes('workflow') && call.includes('update-editor.yml') && call.includes('dev')));
  viewStatus = 'completed';
  const done = await dispatcher.refresh();
  assert.equal(done.state, 'success');
  assert.equal(done.runId, 4242);
}

// --- path 2: saved GitHub token when gh is unavailable or fails -----------
{
  const calls = [];
  let runStatus = 'queued';
  let conclusion = null;
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/dispatches')) return { ok: true, status: 204, text: async () => '' };
    if (String(url).includes('/runs?event=workflow_dispatch')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workflow_runs: [
            {
              id: 99,
              status: 'queued',
              conclusion: null,
              html_url: 'https://github.com/TW199501/dsh-notebook/actions/runs/99',
              created_at: new Date().toISOString(),
            },
          ],
        }),
      };
    }
    if (String(url).endsWith('/actions/runs/99')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: runStatus,
          conclusion,
          html_url: 'https://github.com/TW199501/dsh-notebook/actions/runs/99',
        }),
      };
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const dispatcher = new EditorUpdateDispatcher({
    execFile: async () => {
      const error = new Error('gh not installed');
      error.code = 'ENOENT';
      throw error;
    },
    getToken: async () => 'github_pat_test_token',
    fetch: fakeFetch,
    sleep: async () => {},
  });
  const started = await dispatcher.dispatch({ currentVersion: '3.35.2', targetVersion: '3.35.3' });
  assert.equal(started.state, 'queued');
  assert.equal(started.auth, 'token');
  assert.equal(started.runId, 99);
  assert.equal(started.url, 'https://github.com/TW199501/dsh-notebook/actions/runs/99');
  const dispatchCall = calls.find((call) => call.url.endsWith('/dispatches'));
  assert.equal(dispatchCall.init.method, 'POST');
  assert.equal(dispatchCall.init.headers.authorization, 'Bearer github_pat_test_token');
  assert.deepEqual(JSON.parse(dispatchCall.init.body), { ref: 'dev' });
  assert.equal(calls.filter((call) => call.url.includes('/runs?event=')).length, 1);

  runStatus = 'completed';
  conclusion = 'success';
  const done = await dispatcher.refresh();
  assert.equal(done.state, 'success');
  assert.equal(done.conclusion, 'success');
}

// --- path 3: no usable GitHub authentication => manual Actions page -------
{
  let tokenRead = 0;
  const dispatcher = new EditorUpdateDispatcher({
    execFile: async () => {
      const error = new Error('not signed in');
      error.code = 1;
      throw error;
    },
    getToken: async () => {
      tokenRead += 1;
      return null;
    },
  });
  const result = await dispatcher.dispatch({ currentVersion: '3.35.2', targetVersion: '3.35.3' });
  assert.equal(result.state, 'manual');
  assert.equal(result.auth, 'manual');
  assert.equal(result.runId, null);
  assert.equal(result.url, editorWorkflowUrl());
  assert.match(result.reason, /not signed in/);
  assert.match(result.reason, /no GitHub token/);
  assert.equal(tokenRead, 1);
  assert.equal((await dispatcher.refresh()).state, 'manual');
}

// --- token without actions:write falls through to the manual page ---------
{
  const dispatcher = new EditorUpdateDispatcher({
    execFile: async () => {
      const error = new Error('gh missing');
      error.code = 'ENOENT';
      throw error;
    },
    getToken: async () => 'token_without_actions_scope',
    fetch: async () => ({ ok: false, status: 403, text: async () => 'Resource not accessible by personal access token' }),
  });
  const result = await dispatcher.dispatch({ currentVersion: '3.35.2', targetVersion: '3.35.3' });
  assert.equal(result.state, 'manual');
  assert.match(result.reason, /HTTP 403/);
}

// --- host RPC: requires a checked newer version, passes metadata ----------
{
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-notebook-update-'));
  try {
    let dispatched = null;
    const updater = {
      status: () => ({ state: 'idle' }),
      dispatch: async (meta) => {
        dispatched = meta;
        return { state: 'queued', auth: 'gh', runId: 7, url: 'https://example.test/run/7', ...meta };
      },
      refresh: async () => ({ state: 'in_progress', auth: 'gh', runId: 7 }),
    };
    const host = new NotebookHost({ dshHome: home, version: '1.5.0', tiptapVersion: '3.35.2', editorUpdater: updater });
    const before = await host.handle('editor.startUpdate', {});
    assert.equal(before.ok, false);
    assert.equal(before.error.code, 'notebook/update-unavailable');
    assert.equal(dispatched, null);
    host.tiptapCheck = { latest: '3.35.3', updateAvailable: true, checkedAt: Date.now() };
    const started = await host.handle('editor.startUpdate', {});
    assert.equal(started.ok, true);
    assert.equal(started.value.state, 'queued');
    assert.equal(started.value.targetVersion, '3.35.3');
    assert.deepEqual(dispatched, { currentVersion: '3.35.2', targetVersion: '3.35.3' });
    const status = await host.handle('editor.updateStatus', {});
    assert.equal(status.ok, true);
    assert.equal(status.value.state, 'in_progress');
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}

console.log('check-update: ok (gh, saved token, manual fallback, polling, host guard)');
