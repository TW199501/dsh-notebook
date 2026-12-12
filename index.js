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
  const host = new NotebookHost({ dshHome: dshHome(), version: packageVersion() });

  ctx.effect(() => {
    const dispose = ctx.connection.rpc.handle('/notebook', (endpoint, payload) => host.handle(endpoint, payload));
    return () => {
      Promise.resolve()
        .then(() => dispose())
        .catch((error) => console.warn('notebook: RPC channel disposal failed', error));
    };
  }, 'notebook: rpc channel');

  ctx.effect(() => () => {
    void host.dispose();
  }, 'notebook: storage');
}
