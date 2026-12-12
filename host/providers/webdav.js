/** WebDAV sync provider: PROPFIND, GET, PUT, MKCOL, DELETE. */
import { NotebookError } from '../errors.js';

function fail(code, message, details = {}) {
  return new NotebookError(code, message, details);
}

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function decodeXml(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function tagValue(block, name) {
  const match = block.match(new RegExp(`<(?:[A-Za-z0-9]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9]+:)?${name}>`, 'i'));
  return match === null ? null : decodeXml(match[1].trim());
}

export function createProvider({ config, secrets }) {
  const baseUrl = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  const remotePath = String(config.path || '').replace(/^\/+|\/+$/g, '');
  const username = String(config.username || '').trim();
  const password = String(secrets?.password || '');
  if (baseUrl === '') throw fail('sync/auth-failed', 'WebDAV server URL is not configured');
  const rootUrl = remotePath === '' ? baseUrl : `${baseUrl}/${remotePath.split('/').map(encodeURIComponent).join('/')}`;
  const rootPath = (() => {
    try {
      return new URL(rootUrl).pathname.replace(/\/+$/, '');
    } catch {
      return remotePath === '' ? '' : `/${remotePath}`;
    }
  })();

  function authHeaders() {
    if (username === '' && password === '') return {};
    return { authorization: `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}` };
  }

  function urlFor(relative) {
    const encoded = relative === '' ? '' : relative.split('/').map(encodeURIComponent).join('/');
    return relative === '' ? rootUrl : `${rootUrl}/${encoded}`;
  }

  async function request(method, url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: { ...authHeaders(), ...options.headers },
        body: options.body,
        signal: controller.signal,
      });
    } catch (error) {
      throw fail('sync/network', `WebDAV request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401 || response.status === 403) throw fail('sync/auth-failed', `WebDAV HTTP ${response.status}`);
    if (response.status === 404) throw fail('notebook/not-found', 'WebDAV entry not found');
    if (response.status >= 500) throw fail('sync/network', `WebDAV HTTP ${response.status}`);
    return response;
  }

  async function propfind(url, depth) {
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<d:propfind xmlns:d="DAV:"><d:prop>' +
      '<d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/>' +
      '</d:prop></d:propfind>';
    const response = await request('PROPFIND', url, {
      headers: { depth: String(depth), 'content-type': 'application/xml; charset=utf-8' },
      body,
    });
    const text = await response.text();
    const blocks = text.match(/<(?:[A-Za-z0-9]+:)?response\b[\s\S]*?<\/(?:[A-Za-z0-9]+:)?response>/gi) ?? [];
    return blocks.map((block) => {
      const href = tagValue(block, 'href');
      const isCollection = /<(?:[A-Za-z0-9]+:)?collection\b/i.test(block);
      return {
        href,
        collection: isCollection,
        etag: tagValue(block, 'getetag'),
        size: Number(tagValue(block, 'getcontentlength')) || 0,
        modified: tagValue(block, 'getlastmodified'),
      };
    });
  }

  function relativeFromHref(href) {
    if (typeof href !== 'string') return null;
    let pathname;
    try {
      pathname = new URL(href, rootUrl).pathname;
    } catch {
      return null;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (!decoded.startsWith(rootPath)) return null;
    let relative = decoded.slice(rootPath.length).replace(/^\/+|\/+$/g, '');
    return relative === '' ? '' : relative;
  }

  async function ensureRoot() {
    try {
      await propfind(rootUrl, 0);
    } catch (error) {
      if (error?.code !== 'notebook/not-found') throw error;
      const segments = remotePath.split('/').filter(Boolean);
      let current = baseUrl;
      for (const segment of segments) {
        current = `${current}/${encodeURIComponent(segment)}`;
        const response = await request('MKCOL', current);
        if (![201, 405].includes(response.status)) throw fail('sync/network', `WebDAV MKCOL failed: HTTP ${response.status}`);
      }
    }
  }

  async function listRecursive(url, relative, out, depth = 0) {
    if (depth > 32) return;
    const entries = await propfind(url, 1);
    for (const entry of entries) {
      const child = relativeFromHref(entry.href);
      if (child === null || child === relative) continue;
      if (entry.collection) {
        await listRecursive(urlFor(child), child, out, depth + 1);
      } else if (child.toLowerCase().endsWith('.md')) {
        out.set(child, {
          hash: entryHash(entry),
          size: entry.size,
          id: child,
          modified: entry.modified,
        });
      }
    }
  }

  async function ensureParent(relative) {
    const index = relative.lastIndexOf('/');
    if (index === -1) return;
    const segments = relative.slice(0, index).split('/');
    let url = rootUrl;
    for (const segment of segments) {
      url = `${url}/${encodeURIComponent(segment)}`;
      const response = await request('MKCOL', url);
      if (![201, 405].includes(response.status)) throw fail('sync/network', `WebDAV MKCOL failed: HTTP ${response.status}`);
    }
  }

  function entryHash(entry) {
    return entry.etag || `${entry.modified ?? ''}:${entry.size}`;
  }

  return {
    name: 'webdav',

    async test() {
      try {
        await ensureRoot();
        return { ok: true, detail: 'WebDAV notebook folder is accessible.' };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async list() {
      await ensureRoot();
      const files = new Map();
      await listRecursive(rootUrl, '', files);
      return files;
    },

    async read(relative) {
      const response = await request('GET', urlFor(relative));
      return response.text();
    },

    async write(relative, content) {
      await ensureRoot();
      await ensureParent(relative);
      const response = await request('PUT', urlFor(relative), {
        headers: { 'content-type': 'text/markdown; charset=utf-8' },
        body: content,
      });
      let etag = response.headers.get('etag');
      if (etag === null) {
        const entries = await propfind(urlFor(relative), 0);
        const entry = entries.find((candidate) => relativeFromHref(candidate.href) === relative);
        etag = entry === undefined ? null : entryHash(entry);
      }
      return { hash: etag ?? relative, id: relative };
    },

    async remove(relative) {
      await request('DELETE', urlFor(relative));
    },
  };
}
