/** Provider protocol checks against local mock HTTP servers (no real cloud). */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

import { createProvider as createGithub } from '../host/providers/github.js';
import { createProvider as createGoogle } from '../host/providers/google.js';
import { createProvider as createS3 } from '../host/providers/s3.js';
import { createProvider as createWebdav } from '../host/providers/webdav.js';

const md5 = (value) => crypto.createHash('md5').update(value).digest('hex');
const sha = (value) => crypto.createHash('sha1').update(value).digest('hex');

const github = { files: new Map([['notebook/a.md', '# A']]) };
const webdav = { files: new Map([['notebook/a.md', { content: '# A', etag: '"w1"' }]]), folders: new Set(['', 'notebook']) };
const s3 = { files: new Map([['notebook/a.md', { content: '# A', etag: '"s1"' }]]) };
const google = { files: new Map([['a.md', { id: 'g1', content: '# A', parent: 'root' }]]), nextId: 2 };

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
  response.end(body);
}

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const pathName = decodeURIComponent(url.pathname);
  const body = await readBody(request);

  // GitHub mock ----------------------------------------------------------
  if (pathName.startsWith('/github/')) {
    const rest = pathName.slice('/github'.length);
    if (rest === '/repos/o/r' && request.method === 'GET') {
      return json(response, 200, { private: true, permissions: { push: true } });
    }
    if (rest === '/repos/o/public' && request.method === 'GET') {
      return json(response, 200, { private: false, permissions: { push: true } });
    }
    if (rest === '/repos/o/readonly' && request.method === 'GET') {
      return json(response, 200, { private: true, permissions: { push: false } });
    }
    if (rest.startsWith('/repos/o/') && rest.endsWith('/git/ref/heads/main')) {
      return json(response, 200, { object: { sha: 'commit1' } });
    }
    if (rest.startsWith('/repos/o/') && rest.endsWith('/git/trees/commit1')) {
      return json(response, 200, {
        tree: Array.from(github.files.entries()).map(([file, content]) => ({
          path: file,
          type: 'blob',
          sha: sha(file + content),
          size: Buffer.byteLength(content),
        })),
      });
    }
    const contentsIndex = rest.indexOf('/contents/');
    if (rest.startsWith('/repos/o/') && contentsIndex !== -1) {
      const remoteFile = rest.slice(contentsIndex + '/contents/'.length);
      if (request.method === 'GET') {
        if (!github.files.has(remoteFile)) return json(response, 404, { message: 'Not Found' });
        const content = github.files.get(remoteFile);
        return json(response, 200, { content: Buffer.from(content).toString('base64'), encoding: 'base64', sha: sha(remoteFile + content) });
      }
      if (request.method === 'PUT') {
        const payload = JSON.parse(body.toString('utf8'));
        const content = Buffer.from(payload.content, 'base64').toString('utf8');
        github.files.set(remoteFile, content);
        return json(response, 200, { content: { sha: sha(remoteFile + content) } });
      }
      if (request.method === 'DELETE') {
        github.files.delete(remoteFile);
        return json(response, 200, {});
      }
    }
    return json(response, 404, { message: 'not mocked: ' + request.method + ' ' + pathName });
  }

  // WebDAV mock ----------------------------------------------------------
  if (pathName.startsWith('/webdav')) {
    const rest = pathName.slice('/webdav'.length).replace(/\/+$/, '');
    if (request.method === 'PROPFIND') {
      const depth = request.headers.depth;
      const entries = [];
      const add = (href, folder, content = '') => entries.push(
        `<d:response><d:href>${xml(href)}</d:href><d:propstat><d:prop><d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype>` +
        `<d:getcontentlength>${Buffer.byteLength(content)}</d:getcontentlength>` +
        `<d:getetag>${xml(webdav.files.get(href.slice('/webdav/'.length))?.etag ?? '"dir"')}</d:getetag>` +
        `<d:getlastmodified>${new Date(0).toUTCString()}</d:getlastmodified></d:prop></d:propstat></d:response>`,
      );
      if (rest === '' || rest === '/notebook') {
        if (depth !== '0') {
          for (const folder of webdav.folders) {
            if (folder !== '' && folder !== 'notebook') add(`/webdav/${folder}`, true);
          }
          for (const [file, data] of webdav.files) {
            if (file.startsWith('notebook/')) add(`/webdav/${file}`, false, data.content);
          }
        }
        if (entries.length === 0) add('/webdav/notebook/', true);
      } else {
        const file = rest.replace(/^\/+/, '');
        if (!webdav.files.has(file)) return send(response, 404, 'not found');
        const data = webdav.files.get(file);
        add(`/webdav/${file}`, false, data.content);
      }
      return send(response, 207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`, {
        'content-type': 'application/xml; charset=utf-8',
      });
    }
    if (request.method === 'MKCOL') {
      webdav.folders.add(rest.replace(/^\/+/, ''));
      return send(response, 201, '');
    }
    const file = rest.replace(/^\/+/, '');
    if (request.method === 'PUT') {
      webdav.files.set(file, { content: body.toString('utf8'), etag: `"w${Date.now()}"` });
      return send(response, 201, '');
    }
    if (request.method === 'GET') {
      if (!webdav.files.has(file)) return send(response, 404, 'not found');
      return send(response, 200, webdav.files.get(file).content);
    }
    if (request.method === 'DELETE') {
      webdav.files.delete(file);
      return send(response, 204, '');
    }
    return send(response, 405, 'not mocked');
  }

  // S3 mock --------------------------------------------------------------
  if (pathName.startsWith('/s3/bucket/') || pathName === '/s3/bucket') {
    if (request.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const keys = Array.from(s3.files.entries()).map(([file, data]) => (
        `<Contents><Key>${xml(file)}</Key><ETag>${xml(data.etag)}</ETag><Size>${Buffer.byteLength(data.content)}</Size><LastModified>${new Date(0).toISOString()}</LastModified></Contents>`
      ));
      return send(response, 200, `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.join('')}</ListBucketResult>`, {
        'content-type': 'application/xml',
      });
    }
    const key = pathName.replace(/^\/s3\/bucket\/?/, '');
    if (request.method === 'GET') {
      if (!s3.files.has(key)) return send(response, 404, '<Error><Code>NoSuchKey</Code></Error>');
      return send(response, 200, s3.files.get(key).content);
    }
    if (request.method === 'PUT') {
      s3.files.set(key, { content: body.toString('utf8'), etag: `"s${Date.now()}"` });
      return send(response, 200, '');
    }
    if (request.method === 'DELETE') {
      s3.files.delete(key);
      return send(response, 204, '');
    }
  }

  // Google mock ----------------------------------------------------------
  if (pathName === '/google/token' && request.method === 'POST') {
    return json(response, 200, { access_token: 'google-token', expires_in: 3600 });
  }
  if (pathName.startsWith('/google/drive/files') || pathName.startsWith('/google/upload/files')) {
    const isUpload = pathName.startsWith('/google/upload/files');
    if (!isUpload && request.method === 'GET' && pathName === '/google/drive/files') {
      const query = url.searchParams.get('q') || '';
      if (query.includes('mimeType') && query.includes('folder') && query.includes("name = 'dsh-notebook'")) {
        return json(response, 200, { files: [] });
      }
      if (query.includes('mimeType') && query.includes('folder')) {
        return json(response, 200, { files: [] });
      }
      if (query.includes("name = 'a.md'")) {
        if (!google.files.has('a.md')) return json(response, 200, { files: [] });
        const file = google.files.get('a.md');
        return json(response, 200, { files: [{ id: file.id, name: 'a.md', md5Checksum: md5(file.content), size: String(Buffer.byteLength(file.content)) }] });
      }
      return json(response, 200, {
        files: Array.from(google.files.entries()).map(([name, file]) => ({
          id: file.id, name, mimeType: 'text/markdown', md5Checksum: md5(file.content), size: String(Buffer.byteLength(file.content)),
        })),
      });
    }
    if (request.method === 'POST' && pathName === '/google/drive/files') {
      return json(response, 200, { id: 'root' });
    }
    if (!isUpload && request.method === 'GET' && pathName.startsWith('/google/drive/files/')) {
      const id = pathName.slice('/google/drive/files/'.length);
      const file = Array.from(google.files.values()).find((candidate) => candidate.id === id);
      if (!file) return send(response, 404, 'not found');
      return send(response, 200, file.content);
    }
    if (!isUpload && request.method === 'DELETE') {
      const id = pathName.slice('/google/drive/files/'.length);
      for (const [name, file] of google.files) if (file.id === id) google.files.delete(name);
      return send(response, 204, '');
    }
    if (isUpload && (request.method === 'POST' || request.method === 'PATCH')) {
      const text = body.toString('utf8');
      const metadata = text.match(/\{[\s\S]*?\}\r\n/);
      let name = 'a.md';
      try {
        name = JSON.parse(metadata[0].trim()).name || name;
      } catch {
        /* keep default */
      }
      const split = text.indexOf('\r\n\r\n', text.indexOf('text/markdown'));
      const content = split === -1 ? '# B' : text.slice(split + 4, text.lastIndexOf('\r\n--'));
      const existing = google.files.get(name);
      const id = existing?.id ?? `g${google.nextId++}`;
      google.files.set(name, { id, content, parent: 'root' });
      return json(response, 200, { id, md5Checksum: md5(content) });
    }
  }

  return json(response, 404, { message: 'not mocked' });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function assertProvider(provider, label) {
  const test = await provider.test();
  assert.equal(test.ok, true, `${label} test: ${test.detail}`);
  let files = await provider.list();
  assert.equal(files.has('a.md'), true, `${label} lists a.md`);
  assert.equal(await provider.read('a.md'), '# A', `${label} reads a.md`);
  await provider.write('a.md', '# B');
  assert.equal(await provider.read('a.md'), '# B', `${label} writes a.md`);
  files = await provider.list();
  assert.equal(files.has('a.md'), true, `${label} lists the written file`);
  await provider.remove('a.md');
  files = await provider.list();
  assert.equal(files.has('a.md'), false, `${label} removes a.md`);
}

try {
  const githubProvider = createGithub({
    config: { owner: 'o', repo: 'r', branch: 'main', path: 'notebook', apiBase: `${base}/github` },
    secrets: { token: 'token' },
  });
  await assertProvider(githubProvider, 'github');

  const publicRepo = createGithub({
    config: { owner: 'o', repo: 'public', branch: 'main', path: 'notebook', apiBase: `${base}/github` },
    secrets: { token: 'token' },
  });
  const publicTest = await publicRepo.test();
  assert.equal(publicTest.ok, false, 'public repo is rejected by default');
  assert.equal(publicTest.code, 'sync/public-repo');
  const publicAllowed = createGithub({
    config: { owner: 'o', repo: 'public', branch: 'main', path: 'notebook', allowPublic: true, apiBase: `${base}/github` },
    secrets: { token: 'token' },
  });
  const publicAllowedTest = await publicAllowed.test();
  assert.equal(publicAllowedTest.code, undefined);
  assert.equal(publicAllowedTest.ok, true, 'public repo allowed when allowPublic is set');

  const readonlyRepo = createGithub({
    config: { owner: 'o', repo: 'readonly', branch: 'main', path: 'notebook', apiBase: `${base}/github` },
    secrets: { token: 'token' },
  });
  const readonlyTest = await readonlyRepo.test();
  assert.equal(readonlyTest.ok, false, 'read-only repo is rejected');
  assert.equal(readonlyTest.code, 'sync/not-private');

  const webdavProvider = createWebdav({
    config: { baseUrl: `${base}/webdav`, path: 'notebook', username: 'u' },
    secrets: { password: 'p' },
  });
  await assertProvider(webdavProvider, 'webdav');

  const s3Provider = createS3({
    config: { endpoint: `${base}/s3`, region: 'us-east-1', bucket: 'bucket', prefix: 'notebook', accessKeyId: 'a' },
    secrets: { secretAccessKey: 's' },
  });
  await assertProvider(s3Provider, 's3');

  const googleProvider = createGoogle({
    config: { clientId: 'c', folderId: '', oauthUrl: `${base}/google/token`, driveBase: `${base}/google/drive`, uploadBase: `${base}/google/upload` },
    secrets: { clientSecret: 'cs', refreshToken: 'rt' },
  });
  await assertProvider(googleProvider, 'google');

  console.log('check-providers: ok (github, webdav, s3, google protocol calls)');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
