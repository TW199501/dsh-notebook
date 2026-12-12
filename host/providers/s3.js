/** S3-compatible sync provider with a small SigV4 signer (no AWS SDK). */
import crypto from 'node:crypto';

import { NotebookError } from '../errors.js';

function fail(code, message, details = {}) {
  return new NotebookError(code, message, details);
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest();
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function xmlDecode(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function xmlValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match === null ? null : xmlDecode(match[1].trim());
}

export function createProvider({ config, secrets }) {
  const endpoint = String(config.endpoint || '').trim().replace(/\/+$/, '');
  const region = String(config.region || '').trim() || 'us-east-1';
  const bucket = String(config.bucket || '').trim();
  const prefix = String(config.prefix || '').replace(/^\/+|\/+$/g, '');
  const accessKeyId = String(config.accessKeyId || '').trim();
  const secretAccessKey = String(secrets?.secretAccessKey || '').trim();
  if (endpoint === '' || bucket === '') throw fail('sync/auth-failed', 'S3 endpoint and bucket are required');
  if (accessKeyId === '' || secretAccessKey === '') throw fail('sync/auth-failed', 'S3 access key ID and secret are required');

  const base = new URL(endpoint);
  const host = base.host;
  const rootPath = `${base.pathname.replace(/\/+$/, '')}/${encodeRfc3986(bucket)}`.replace(/\/+/g, '/');

  function objectKey(relative) {
    return prefix === '' ? relative : `${prefix}/${relative}`;
  }

  function keyPath(key) {
    return `${rootPath}/${key.split('/').map(encodeRfc3986).join('/')}`;
  }

  function signedRequest(method, key, query = {}, body = null) {
    const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const dateStamp = amzDate.slice(0, 8);
    const payload = body === null ? '' : body;
    const payloadHash = sha256Hex(payload);
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((name) => `${encodeRfc3986(name)}=${encodeRfc3986(query[name])}`)
      .join('&');
    const canonicalUri = key === null ? `${rootPath}/` : keyPath(key);
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = `${method}\n${canonicalUri}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`;
    const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const regionKey = hmac(dateKey, region);
    const serviceKey = hmac(regionKey, 's3');
    const signingKey = hmac(serviceKey, 'aws4_request');
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return {
      url: `${base.origin}${canonicalUri}${canonicalQuery === '' ? '' : `?${canonicalQuery}`}`,
      headers: {
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        authorization,
        ...(body === null ? {} : { 'content-type': 'text/markdown; charset=utf-8' }),
      },
    };
  }

  async function request(method, key, query = {}, body = null) {
    const signed = signedRequest(method, key, query, body);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let response;
    try {
      response = await fetch(signed.url, { method, headers: signed.headers, body, signal: controller.signal });
    } catch (error) {
      throw fail('sync/network', `S3 request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    if (response.ok) return response;
    const text = await response.text().catch(() => '');
    const code = xmlValue(text, 'Code');
    const message = xmlValue(text, 'Message') || `S3 HTTP ${response.status}`;
    if (response.status === 401 || response.status === 403 || code === 'SignatureDoesNotMatch') {
      throw fail('sync/auth-failed', message);
    }
    if (response.status === 404 || code === 'NoSuchKey') throw fail('notebook/not-found', message);
    throw fail('sync/network', message);
  }

  async function listPage(token) {
    const query = { 'list-type': '2', 'max-keys': '1000' };
    if (prefix !== '') query.prefix = `${prefix}/`;
    if (token !== null) query['continuation-token'] = token;
    const response = await request('GET', null, query);
    const xml = await response.text();
    const keys = [];
    const contents = xml.match(/<Contents>[\s\S]*?<\/Contents>/gi) ?? [];
    for (const block of contents) {
      const key = xmlValue(block, 'Key');
      if (key === null) continue;
      keys.push({
        key,
        etag: (xmlValue(block, 'ETag') || '').replace(/^"|"$/g, ''),
        size: Number(xmlValue(block, 'Size')) || 0,
        modified: xmlValue(block, 'LastModified'),
      });
    }
    const truncated = xmlValue(xml, 'IsTruncated') === 'true';
    const next = truncated ? xmlValue(xml, 'NextContinuationToken') : null;
    return { keys, next };
  }

  return {
    name: 's3',

    async test() {
      try {
        await listPage(null);
        return { ok: true, detail: `S3 bucket ${bucket} is accessible.` };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async list() {
      const files = new Map();
      let token = null;
      do {
        const page = await listPage(token);
        for (const entry of page.keys) {
          if (!entry.key.toLowerCase().endsWith('.md')) continue;
          const relative = prefix === '' ? entry.key : entry.key.startsWith(`${prefix}/`) ? entry.key.slice(prefix.length + 1) : null;
          if (relative === null || relative === '') continue;
          files.set(relative, { hash: entry.etag || `${entry.modified ?? ''}:${entry.size}`, size: entry.size, id: entry.key, modified: entry.modified });
        }
        token = page.next;
      } while (token !== null);
      return files;
    },

    async read(relative) {
      const response = await request('GET', objectKey(relative));
      return response.text();
    },

    async write(relative, content) {
      const key = objectKey(relative);
      const response = await request('PUT', key, {}, content);
      const etag = (response.headers.get('etag') || '').replace(/^"|"$/g, '');
      return { hash: etag || sha256Hex(content), id: key };
    },

    async remove(relative) {
      await request('DELETE', objectKey(relative));
    },
  };
}
