/** Google Drive sync provider using OAuth refresh tokens and the Drive v3 API. */
import { NotebookError } from '../errors.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_BASE = 'https://www.googleapis.com/drive/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function fail(code, message, details = {}) {
  return new NotebookError(code, message, details);
}

function encodePath(value) {
  return value.split('/').map(encodeURIComponent).join('/');
}

export function createProvider({ config, secrets }) {
  const tokenUrl = String(config.oauthUrl || TOKEN_URL);
  const DRIVE = String(config.driveBase || DRIVE_BASE).replace(/\/+$/, '');
  const UPLOAD = String(config.uploadBase || UPLOAD_BASE).replace(/\/+$/, '');
  const folderConfig = String(config.folderId || '').trim();
  const clientId = String(config.clientId || '').trim();
  const clientSecret = String(secrets?.clientSecret || '').trim();
  const refreshToken = String(secrets?.refreshToken || '').trim();
  let token = null;
  let tokenExpiresAt = 0;
  let rootFolderId = folderConfig === '' ? null : folderConfig;
  const folderCache = new Map();

  async function accessToken() {
    if (token !== null && Date.now() < tokenExpiresAt) return token;
    if (clientId === '' || clientSecret === '' || refreshToken === '') {
      throw fail('sync/auth-failed', 'Google Drive OAuth client ID, client secret and refresh token are required');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }).toString(),
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || typeof payload?.access_token !== 'string') {
        throw fail('sync/auth-failed', 'Google Drive token refresh failed');
      }
      token = payload.access_token;
      tokenExpiresAt = Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000 - 60000;
      return token;
    } catch (error) {
      if (error instanceof NotebookError) throw error;
      throw fail('sync/network', `Google Drive token request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function driveFetch(method, url, body, contentType) {
    const access = await accessToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${access}`,
          ...(body === undefined ? {} : { 'content-type': contentType || 'application/json' }),
        },
        body,
        signal: controller.signal,
      });
    } catch (error) {
      throw fail('sync/network', `Google Drive request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    return response;
  }

  async function driveJson(method, path, body) {
    const response = await driveFetch(method, path.startsWith('http') ? path : `${DRIVE}${path}`, body === undefined ? undefined : JSON.stringify(body));
    const payload = await response.json().catch(() => null);
    if (response.ok) return payload;
    const message = typeof payload?.error?.message === 'string' ? payload.error.message : `Google Drive HTTP ${response.status}`;
    if (response.status === 401) throw fail('sync/auth-failed', message);
    if (response.status === 403) throw fail('sync/auth-failed', message);
    if (response.status === 404) throw fail('notebook/not-found', message);
    throw fail('sync/network', message);
  }

  async function listFolder(id) {
    const files = [];
    let pageToken = null;
    do {
      const params = new URLSearchParams({
        q: `'${id.replace(/'/g, "\\'")}' in parents and trashed = false`,
        fields: 'nextPageToken,files(id,name,mimeType,md5Checksum,size,modifiedTime,parents)',
        pageSize: '1000',
        ...(pageToken === null ? {} : { pageToken }),
      });
      const payload = await driveJson('GET', `/files?${params.toString()}`);
      for (const file of Array.isArray(payload?.files) ? payload.files : []) files.push(file);
      pageToken = typeof payload?.nextPageToken === 'string' ? payload.nextPageToken : null;
    } while (pageToken !== null);
    return files;
  }

  async function findOrCreateFolder(name, parentId) {
    const params = new URLSearchParams({
      q: `name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${parentId.replace(/'/g, "\\'")}' in parents`,
      fields: 'files(id,name)',
      pageSize: '10',
    });
    const payload = await driveJson('GET', `/files?${params.toString()}`);
    const existing = Array.isArray(payload?.files) && payload.files.length > 0 ? payload.files[0] : null;
    if (existing !== null && typeof existing.id === 'string') return existing.id;
    const created = await driveJson('POST', '/files', {
      name,
      mimeType: FOLDER_MIME,
      parents: [parentId],
    });
    if (typeof created?.id !== 'string') throw fail('sync/network', 'Google Drive did not create the folder');
    return created.id;
  }

  async function ensureRootFolder() {
    if (rootFolderId !== null) return rootFolderId;
    const params = new URLSearchParams({
      q: `name = 'dsh-notebook' and mimeType = '${FOLDER_MIME}' and trashed = false`,
      fields: 'files(id,name)',
      pageSize: '10',
    });
    const payload = await driveJson('GET', `/files?${params.toString()}`);
    const existing = Array.isArray(payload?.files) && payload.files.length > 0 ? payload.files[0] : null;
    if (existing !== null && typeof existing.id === 'string') {
      rootFolderId = existing.id;
      return rootFolderId;
    }
    const created = await driveJson('POST', '/files', { name: 'dsh-notebook', mimeType: FOLDER_MIME });
    if (typeof created?.id !== 'string') throw fail('sync/network', 'Google Drive did not create the notebook folder');
    rootFolderId = created.id;
    return rootFolderId;
  }

  async function folderIdFor(relativeFolder) {
    if (relativeFolder === '') return ensureRootFolder();
    if (folderCache.has(relativeFolder)) return folderCache.get(relativeFolder);
    const segments = relativeFolder.split('/');
    let parent = await ensureRootFolder();
    let currentPath = '';
    for (const segment of segments) {
      currentPath = currentPath === '' ? segment : `${currentPath}/${segment}`;
      if (folderCache.has(currentPath)) {
        parent = folderCache.get(currentPath);
        continue;
      }
      const id = await findOrCreateFolder(segment, parent);
      folderCache.set(currentPath, id);
      parent = id;
    }
    return parent;
  }

  async function listRecursive(folderId, relative, out, depth = 0) {
    if (depth > 32) return;
    const files = await listFolder(folderId);
    for (const file of files) {
      if (typeof file.name !== 'string' || typeof file.id !== 'string') continue;
      const child = relative === '' ? file.name : `${relative}/${file.name}`;
      if (file.mimeType === FOLDER_MIME) {
        await listRecursive(file.id, child, out, depth + 1);
      } else if (file.name.toLowerCase().endsWith('.md')) {
        out.set(child, {
          hash: typeof file.md5Checksum === 'string' ? file.md5Checksum : file.id,
          size: Number(file.size) || 0,
          id: file.id,
          modified: file.modifiedTime,
        });
      }
    }
  }

  async function findFile(relative) {
    const index = relative.lastIndexOf('/');
    const folder = index === -1 ? '' : relative.slice(0, index);
    const name = index === -1 ? relative : relative.slice(index + 1);
    const parent = await folderIdFor(folder);
    const params = new URLSearchParams({
      q: `name = '${name.replace(/'/g, "\\'")}' and trashed = false and '${parent.replace(/'/g, "\\'")}' in parents`,
      fields: 'files(id,name,md5Checksum,size,modifiedTime)',
      pageSize: '10',
    });
    const payload = await driveJson('GET', `/files?${params.toString()}`);
    return Array.isArray(payload?.files) && payload.files.length > 0 ? payload.files[0] : null;
  }

  function multipartBody(metadata, content) {
    const boundary = `dsh-notebook-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const head =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n`;
    const tail = `\r\n--${boundary}--\r\n`;
    return { boundary, body: Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from(content, 'utf8'), Buffer.from(tail, 'utf8')]) };
  }

  return {
    name: 'google',

    async test() {
      try {
        await accessToken();
        await ensureRootFolder();
        return { ok: true, detail: 'Google Drive notebook folder is accessible.' };
      } catch (error) {
        if (process.env.DSH_NOTEBOOK_DEBUG) console.error(error);
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async list() {
      const root = await ensureRootFolder();
      const files = new Map();
      await listRecursive(root, '', files);
      return files;
    },

    async read(relative) {
      const file = await findFile(relative);
      if (file === null) throw fail('notebook/not-found', `Google Drive file not found: ${relative}`);
      const response = await driveFetch('GET', `${DRIVE}/files/${encodeURIComponent(file.id)}?alt=media`);
      if (!response.ok) throw fail('notebook/not-found', `Google Drive file not found: ${relative}`);
      return response.text();
    },

    async write(relative, content) {
      const index = relative.lastIndexOf('/');
      const folder = index === -1 ? '' : relative.slice(0, index);
      const name = index === -1 ? relative : relative.slice(index + 1);
      const parent = await folderIdFor(folder);
      const existing = await findFile(relative);
      const metadata = existing === null
        ? { name, parents: [parent], mimeType: 'text/markdown' }
        : { name, mimeType: 'text/markdown' };
      const { boundary, body } = multipartBody(metadata, content);
      const url = existing === null
        ? `${UPLOAD}/files?uploadType=multipart&fields=id,md5Checksum,modifiedTime`
        : `${UPLOAD}/files/${encodeURIComponent(existing.id)}?uploadType=multipart&fields=id,md5Checksum,modifiedTime`;
      const response = await driveFetch(existing === null ? 'POST' : 'PATCH', url, body, `multipart/related; boundary=${boundary}`);
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw fail('sync/network', `Google Drive upload failed: HTTP ${response.status}`);
      const id = payload?.id ?? existing?.id;
      if (typeof id !== 'string') throw fail('sync/network', 'Google Drive did not return a file id');
      return { hash: typeof payload?.md5Checksum === 'string' ? payload.md5Checksum : id, id };
    },

    async remove(relative) {
      const file = await findFile(relative);
      if (file === null) throw fail('notebook/not-found', `Google Drive file not found: ${relative}`);
      const response = await driveFetch('DELETE', `${DRIVE}/files/${encodeURIComponent(file.id)}`);
      if (!response.ok && response.status !== 404) throw fail('sync/network', `Google Drive delete failed: HTTP ${response.status}`);
    },
  };
}
