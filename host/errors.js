/** Typed failures shared by the Host file layer and the `/notebook` RPC channel. */
export class NotebookError extends Error {
  /**
   * @param {string} code stable `notebook/*` code consumed by the Client.
   * @param {string} message human-readable message.
   * @param {object} [details] optional JSON-compatible details.
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'NotebookError';
    this.code = code;
    this.details = details;
  }
}

export function invalidPath(message = 'Invalid notebook path') {
  return new NotebookError('notebook/invalid-path', message);
}

export function notFound(message = 'Notebook entry not found') {
  return new NotebookError('notebook/not-found', message);
}

export function ioError(message, details = {}) {
  return new NotebookError('notebook/io', message, details);
}
