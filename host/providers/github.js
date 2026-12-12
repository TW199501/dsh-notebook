/** GitHub Contents API sync provider (no git CLI). */
import { NotebookError } from '../errors.js';

const API_BASE = 'https://api.github.com';

function fail(code, message, details = {}) {
  return new NotebookError(code, message, details);
}

function splitRepo(config) {
  const owner = String(config.owner || '').trim().replace(/^\/+/, '');
  const repo = String(config.repo || '').trim().replace(/\.git$/i, '');
  if (owner === '' || repo === '') throw fail('sync/auth-failed', 'GitHub owner/repo is not configured');
  return { owner, repo };
}

function prefixOf(config) {
  return String(config.path || '').replace(/^\/+|\/+$/g, '');
}

function remotePath(relative, prefix) {
  return prefix === '' ? relative : `${prefix}/${relative}`;
}

export function createProvider({ config, secrets }) {
  const { owner, repo } = splitRepo(config);
  const apiBase = String(config.apiBase || API_BASE).replace(/\/+$/, '');
  const branch = String(config.branch || 'main').trim() || 'main';
  const prefix = prefixOf(config);
  const token = String(secrets?.token || '').trim();

  async function request(method, endpoint, body) {
    if (token === '') throw fail('sync/auth-failed', 'GitHub token is not configured');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let response;
    try {
      response = await fetch(`${apiBase}${endpoint}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'dsh-notebook',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      throw fail('sync/network', `GitHub request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.ok) return payload;
    const message = typeof payload?.message === 'string' ? payload.message : `GitHub HTTP ${response.status}`;
    if (response.status === 401) throw fail('sync/auth-failed', message);
    if (response.status === 404) throw fail('notebook/not-found', message);
    if (response.status === 409 || response.status === 422) throw fail('notebook/conflict', message);
    if (response.status === 403) throw fail('sync/not-private', message);
    throw fail('sync/network', message);
  }

  async function repoInfo() {
    return request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  }

  async function branchSha() {
    const ref = await request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
    );
    const sha = ref?.object?.sha;
    if (typeof sha !== 'string') throw fail('sync/network', `GitHub branch ${branch} has no commit`);
    return sha;
  }

  async function contentPath(relative) {
    const target = remotePath(relative, prefix);
    const encoded = target.split('/').map(encodeURIComponent).join('/');
    return request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}?ref=${encodeURIComponent(branch)}`,
    );
  }

  return {
    name: 'github',

    async test() {
      try {
        const info = await repoInfo();
        if (info.private !== true && config.allowPublic !== true) {
          return {
            ok: false,
            code: 'sync/public-repo',
            detail: 'Repository is public; enable "allow public" or use a private repository.',
          };
        }
        if (info.permissions?.push !== true) {
          return {
            ok: false,
            code: 'sync/not-private',
            detail: 'Token can read this repository but has no push permission.',
          };
        }
        await branchSha();
        return { ok: true, detail: `GitHub ${owner}/${repo} is ready.` };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async list() {
      const sha = await branchSha();
      const tree = await request(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${sha}?recursive=1`,
      );
      const files = new Map();
      const normalizedPrefix = prefix === '' ? '' : `${prefix}/`;
      for (const entry of Array.isArray(tree?.tree) ? tree.tree : []) {
        if (entry.type !== 'blob' || typeof entry.path !== 'string') continue;
        if (!entry.path.toLowerCase().endsWith('.md')) continue;
        if (normalizedPrefix !== '' && !entry.path.startsWith(normalizedPrefix)) continue;
        const relative = normalizedPrefix === '' ? entry.path : entry.path.slice(normalizedPrefix.length);
        if (relative === '') continue;
        files.set(relative, { hash: entry.sha, size: entry.size ?? 0, id: entry.sha });
      }
      return files;
    },

    async read(relative) {
      const payload = await contentPath(relative);
      if (typeof payload?.content !== 'string') throw fail('notebook/not-found', `GitHub file not found: ${relative}`);
      return Buffer.from(payload.content, payload.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
    },

    async write(relative, content) {
      const target = remotePath(relative, prefix);
      const encoded = target.split('/').map(encodeURIComponent).join('/');
      let sha = null;
      try {
        const current = await contentPath(relative);
        if (typeof current?.sha === 'string') sha = current.sha;
      } catch (error) {
        if (error?.code !== 'notebook/not-found') throw error;
      }
      const body = {
        message: `notebook: update ${relative}`,
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch,
        ...(sha === null ? {} : { sha }),
      };
      const result = await request('PUT', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}`, body);
      const newSha = result?.content?.sha;
      if (typeof newSha !== 'string') throw fail('sync/network', 'GitHub did not return a content sha');
      return { hash: newSha, id: newSha };
    },

    async remove(relative) {
      const target = remotePath(relative, prefix);
      const encoded = target.split('/').map(encodeURIComponent).join('/');
      const current = await contentPath(relative);
      const sha = current?.sha;
      if (typeof sha !== 'string') throw fail('notebook/not-found', `GitHub file not found: ${relative}`);
      await request('DELETE', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}`, {
        message: `notebook: delete ${relative}`,
        sha,
        branch,
      });
    },
  };
}
