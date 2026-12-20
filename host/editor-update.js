/**
 * Trigger the repository's existing TipTap update workflow from Settings.
 *
 * Authentication is tried in the documented order:
 *   1. a locally installed, signed-in `gh` CLI;
 *   2. the GitHub token already saved in Notebook's GitHub sync settings;
 *   3. otherwise the caller receives a manual link to the Actions page.
 *
 * The workflow itself remains responsible for update → rebuild → checks →
 * opening a PR. Nothing here merges or releases anything.
 */
import { execFile } from 'node:child_process';

export const EDITOR_UPDATE_REPO = 'TW199501/dsh-notebook';
export const EDITOR_UPDATE_WORKFLOW = 'update-editor.yml';
export const EDITOR_UPDATE_REF = 'dev';

export function editorWorkflowUrl(repo = EDITOR_UPDATE_REPO, workflow = EDITOR_UPDATE_WORKFLOW) {
  return `https://github.com/${repo}/actions/workflows/${workflow}`;
}

export function editorRunUrl(repo, runId) {
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/** Collapse GitHub's run status/conclusion into the states the UI shows. */
export function normalizeRunState(status, conclusion) {
  if (status === 'completed') return conclusion === 'success' ? 'success' : 'failure';
  if (status === 'in_progress') return 'in_progress';
  if (status === 'queued' || status === 'waiting' || status === 'pending' || status === 'requested') return 'queued';
  if (conclusion === 'success') return 'success';
  if (typeof conclusion === 'string' && conclusion !== '') return 'failure';
  return 'dispatched';
}

function errorText(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
  const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : '';
  return (stderr || stdout || error?.message || String(error)).split('\n').slice(-4).join(' ').trim();
}

function defaultExecFile(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = String(stdout ?? '');
        error.stderr = String(stderr ?? '');
        reject(error);
      } else {
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    });
  });
}

const DEFAULT_GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'];

export class EditorUpdateDispatcher {
  /**
   * @param {{
   *   repo?: string,
   *   ref?: string,
   *   workflow?: string,
   *   getToken?: () => Promise<string|null>,
   *   execFile?: typeof defaultExecFile,
   *   fetch?: typeof fetch,
   *   sleep?: (ms: number) => Promise<void>,
   *   ghCandidates?: string[],
   * }} options
   */
  constructor(options = {}) {
    this.repo = options.repo || EDITOR_UPDATE_REPO;
    this.ref = options.ref || EDITOR_UPDATE_REF;
    this.workflow = options.workflow || EDITOR_UPDATE_WORKFLOW;
    this.getToken = options.getToken || (async () => null);
    this.exec = options.execFile || defaultExecFile;
    this.fetchImpl = options.fetch || ((url, init) => fetch(url, init));
    this.sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.ghCandidates = options.ghCandidates || DEFAULT_GH_CANDIDATES;
    this.current = null;
  }

  /** Current/last workflow attempt; `idle` before the first click. */
  status() {
    if (this.current === null) return { state: 'idle' };
    return { ...this.current };
  }

  async runGh(command, args) {
    return this.exec(command, args, { timeout: 25000, maxBuffer: 2 * 1024 * 1024, env: process.env });
  }

  async findGh() {
    let missing = true;
    for (const command of this.ghCandidates) {
      try {
        await this.runGh(command, ['auth', 'status', '--hostname', 'github.com']);
        return { ok: true, command };
      } catch (error) {
        const code = error?.code;
        if (code === 'ENOENT') continue;
        missing = false;
        return { ok: false, reason: 'gh is installed but not signed in to github.com' };
      }
    }
    return { ok: false, reason: missing ? 'gh CLI is not installed' : 'gh CLI is not signed in to github.com' };
  }

  /**
   * Try every authentication path in order. Returns the updated attempt:
   * state `manual` means the client should open the Actions page for the user.
   */
  async dispatch(meta = {}) {
    if (
      this.current !== null &&
      (this.current.state === 'queued' || this.current.state === 'in_progress' || this.current.state === 'dispatched')
    ) {
      return { ...this.current, alreadyRunning: true };
    }
    const reasons = [];
    const gh = await this.findGh();
    if (gh.ok) {
      try {
        return await this.dispatchWithGh(gh.command, meta);
      } catch (error) {
        reasons.push(`gh workflow run failed: ${errorText(error)}`);
      }
    } else {
      reasons.push(gh.reason || 'gh CLI is unavailable');
    }

    let token = null;
    try {
      token = await this.getToken();
    } catch (error) {
      reasons.push(`cannot read the saved GitHub token: ${errorText(error)}`);
    }
    if (typeof token === 'string' && token !== '') {
      try {
        return await this.dispatchWithToken(token, meta);
      } catch (error) {
        reasons.push(`GitHub API dispatch failed: ${errorText(error)}`);
      }
    } else {
      reasons.push('no GitHub token is saved in Settings → GitHub');
    }

    this.current = {
      state: 'manual',
      auth: 'manual',
      runId: null,
      url: editorWorkflowUrl(this.repo, this.workflow),
      ...meta,
      startedAt: Date.now(),
      reason: reasons.join('; '),
    };
    return { ...this.current };
  }

  async dispatchWithGh(command, meta) {
    const startedAt = Date.now();
    const result = await this.runGh(command, [
      'workflow',
      'run',
      this.workflow,
      '--repo',
      this.repo,
      '--ref',
      this.ref,
    ]);
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    let runId = null;
    let url = null;
    const match = output.match(/https?:\/\/[^\s"']+\/actions\/runs\/(\d+)/);
    if (match !== null) {
      runId = Number(match[1]);
      url = match[0];
    }
    if (runId === null) runId = await this.findRunIdWithGh(command, startedAt);
    if (runId !== null && url === null) url = editorRunUrl(this.repo, runId);

    let runState = 'dispatched';
    if (runId !== null) {
      try {
        const run = await this.viewRunWithGh(command, runId);
        runState = run.state;
      } catch (error) {
        // The dispatch itself succeeded; keep it visible even if the first
        // status lookup raced with GitHub.
      }
    }
    this.current = {
      state: runState,
      auth: 'gh',
      runId,
      url: url || editorWorkflowUrl(this.repo, this.workflow),
      ...meta,
      startedAt,
    };
    return { ...this.current };
  }

  async findRunIdWithGh(command, startedAt) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (attempt > 0) await this.sleep(1000);
      try {
        const result = await this.runGh(command, [
          'run',
          'list',
          '--repo',
          this.repo,
          '--workflow',
          this.workflow,
          '--event',
          'workflow_dispatch',
          '--branch',
          this.ref,
          '--limit',
          '10',
          '--json',
          'databaseId,createdAt,url,status,conclusion',
        ]);
        const runs = JSON.parse(result.stdout);
        const candidates = (Array.isArray(runs) ? runs : [])
          .filter((run) => typeof run?.createdAt === 'string' && Date.parse(run.createdAt) >= startedAt - 5000)
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        if (candidates.length > 0 && typeof candidates[0].databaseId === 'number') return candidates[0].databaseId;
      } catch (error) {
        return null;
      }
    }
    return null;
  }

  async viewRunWithGh(command, runId) {
    const result = await this.runGh(command, [
      'run',
      'view',
      String(runId),
      '--repo',
      this.repo,
      '--json',
      'status,conclusion,url',
    ]);
    const data = JSON.parse(result.stdout);
    return {
      state: normalizeRunState(data.status, data.conclusion),
      rawStatus: data.status ?? null,
      conclusion: data.conclusion ?? null,
      url: typeof data.url === 'string' ? data.url : editorRunUrl(this.repo, runId),
    };
  }

  githubHeaders(token) {
    return {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'dsh-notebook',
    };
  }

  async dispatchWithToken(token, meta) {
    const startedAt = Date.now();
    const headers = this.githubHeaders(token);
    const dispatch = await this.fetchImpl(
      `https://api.github.com/repos/${this.repo}/actions/workflows/${this.workflow}/dispatches`,
      { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ ref: this.ref }) },
    );
    if (!dispatch.ok) {
      const detail = await dispatch.text().catch(() => '');
      const error = new Error(`GitHub API answered HTTP ${dispatch.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
      error.status = dispatch.status;
      throw error;
    }

    let run = null;
    for (let attempt = 0; attempt < 5 && run === null; attempt += 1) {
      if (attempt > 0) await this.sleep(800);
      const list = await this.fetchImpl(
        `https://api.github.com/repos/${this.repo}/actions/workflows/${this.workflow}/runs?event=workflow_dispatch&branch=${encodeURIComponent(this.ref)}&per_page=10`,
        { headers },
      );
      if (!list.ok) break;
      const payload = await list.json().catch(() => null);
      const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
      const matching = runs
        .filter((item) => typeof item?.created_at === 'string' && Date.parse(item.created_at) >= startedAt - 5000)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      if (matching.length > 0) run = matching[0];
    }

    if (run === null) {
      this.current = {
        state: 'dispatched',
        auth: 'token',
        runId: null,
        url: editorWorkflowUrl(this.repo, this.workflow),
        ...meta,
        startedAt,
      };
      return { ...this.current };
    }
    this.current = {
      state: normalizeRunState(run.status, run.conclusion),
      auth: 'token',
      runId: typeof run.id === 'number' ? run.id : null,
      url: typeof run.html_url === 'string' ? run.html_url : editorWorkflowUrl(this.repo, this.workflow),
      rawStatus: run.status ?? null,
      conclusion: run.conclusion ?? null,
      ...meta,
      startedAt,
    };
    return { ...this.current };
  }

  /** Poll the in-flight run once; terminal or manual states are returned as-is. */
  async refresh() {
    if (this.current === null) return { state: 'idle' };
    if (this.current.state === 'manual' || this.current.state === 'success' || this.current.state === 'failure') {
      return { ...this.current };
    }
    if (typeof this.current.runId !== 'number') return { ...this.current };
    try {
      let update;
      if (this.current.auth === 'gh') {
        const gh = await this.findGh();
        if (!gh.ok) throw new Error(gh.reason || 'gh CLI is unavailable');
        update = await this.viewRunWithGh(gh.command, this.current.runId);
      } else if (this.current.auth === 'token') {
        const token = await this.getToken();
        if (typeof token !== 'string' || token === '') throw new Error('the saved GitHub token is no longer available');
        const response = await this.fetchImpl(`https://api.github.com/repos/${this.repo}/actions/runs/${this.current.runId}`, {
          headers: this.githubHeaders(token),
        });
        if (!response.ok) throw new Error(`GitHub API answered HTTP ${response.status}`);
        const run = await response.json().catch(() => null);
        update = {
          state: normalizeRunState(run?.status, run?.conclusion),
          rawStatus: run?.status ?? null,
          conclusion: run?.conclusion ?? null,
          url: typeof run?.html_url === 'string' ? run.html_url : this.current.url,
        };
      } else {
        return { ...this.current };
      }
      this.current = {
        ...this.current,
        ...update,
        error: undefined,
      };
    } catch (error) {
      this.current = { ...this.current, error: errorText(error) };
    }
    return { ...this.current };
  }
}
