/** Host half: the `/notebook` RPC channel and the file-backed storage runtime. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NotebookHost } from './host/host.js';

/** Connection provides the authenticated, transport-neutral RPC channel. */
export const inject = ['connection'];

function packageVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : '0.0.0';
  } catch (error) {
    return '0.0.0';
  }
}

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  let credentials;
  try {
    credentials = ctx.get('credentials');
  } catch (error) {
    credentials = undefined;
  }
  const host = new NotebookHost({ dshHome: dshHome(), version: packageVersion(), credentials });

  // Host↔Host contract for dsh-learning-tutor and any same-realm consumer:
  // expose the current root directory without forcing them through the
  // browser↔Host RPC channel.
  ctx.provide('notebook', {
    rootDir: () => host.getRoot(),
    onChange: (listener) => host.onChange(listener),
  });

  // Resolve the persisted root early so a same-realm consumer (learning-tutor)
  // reads the user's configured directory even before the first notebook RPC.
  void host.ensureRoot().catch((error) => console.warn('notebook: root load failed', error));

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: '/api/notebook',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        let body;
        try {
          body = await request.json();
        } catch (error) {
          return new Response('notebook: body must be JSON', { status: 400 });
        }
        if (
          body === null ||
          typeof body !== 'object' ||
          body.type !== 'client-request' ||
          typeof body.rpcId !== 'string' ||
          body.method !== 'notebook'
        ) {
          return new Response('notebook: invalid client-request envelope', { status: 400 });
        }
        const call = body.payload;
        const endpoint = call !== null && typeof call === 'object' && typeof call.endpoint === 'string' ? call.endpoint : '';
        const payload = call !== null && typeof call === 'object' ? call.payload : undefined;
        const result = await host.handle(endpoint, payload);
        return Response.json({ type: 'server-response', rpcId: body.rpcId, result });
      },
    });
    return () => {
      Promise.resolve()
        .then(() => dispose())
        .catch((error) => console.warn('notebook: RPC route disposal failed', error));
    };
  }, 'notebook: rpc route');

  ctx.effect(() => () => {
    void host.dispose();
  }, 'notebook: storage');
}
