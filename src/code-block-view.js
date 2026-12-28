/**
 * CodeBlock with a one-click copy button.
 *
 * TipTap's open-source CodeBlock extension has no NodeView or copy affordance
 * (the official Copy to Clipboard Button belongs to its separate paid UI
 * Components), so this small NodeView adds our own button while keeping the
 * standard `codeBlock` node name and Markdown serialization.
 */
import { CodeBlock } from '@tiptap/extension-code-block';
import { writeTextToClipboard } from './clipboard.js';

const svg = (paths) =>
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">' +
  paths
    .map(
      (d) =>
        `<path d="${d}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('') +
  '</svg>';

const COPY_ICON = svg([
  'M8.6 8.4h9.9a1 1 0 0 1 1 1v9.9a1 1 0 0 1-1 1H8.6a1 1 0 0 1-1-1V9.4a1 1 0 0 1 1-1z',
  'M5.6 15.4h-.9a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1h9.9a1 1 0 0 1 1 1v.9',
]);
const CHECK_ICON = svg(['M5 12.5l4.2 4.2L19 7']);

const DEFAULT_LABELS = { copy: 'Copy code', copied: 'Copied', failed: 'Copy failed' };

export const NotebookCodeBlock = CodeBlock.extend({
  addOptions() {
    return { ...this.parent?.(), labels: DEFAULT_LABELS };
  },
  addNodeView() {
    return ({ node, extension }) => {
      const labels = { ...DEFAULT_LABELS, ...extension.options.labels };
      const dom = document.createElement('div');
      dom.className = 'dsh-nb-codeBlock';

      const controls = document.createElement('div');
      controls.className = 'dsh-nb-codeBlockTools';
      controls.contentEditable = 'false';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dsh-nb-codeCopy';
      button.contentEditable = 'false';
      button.dataset.state = 'idle';
      button.setAttribute('aria-label', labels.copy);
      button.title = labels.copy;
      button.innerHTML = COPY_ICON;
      controls.appendChild(button);

      const status = document.createElement('span');
      status.className = 'dsh-nb-codeCopyStatus';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      controls.appendChild(status);

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      pre.appendChild(code);
      dom.append(controls, pre);

      let text = node.textContent;
      let timer = null;

      const setState = (next) => {
        button.dataset.state = next;
        if (next === 'copied') {
          button.innerHTML = CHECK_ICON;
          button.setAttribute('aria-label', labels.copied);
          button.title = labels.copied;
          status.textContent = labels.copied;
        } else if (next === 'failed') {
          button.innerHTML = COPY_ICON;
          button.setAttribute('aria-label', labels.failed);
          button.title = labels.failed;
          status.textContent = labels.failed;
        } else {
          button.innerHTML = COPY_ICON;
          button.setAttribute('aria-label', labels.copy);
          button.title = labels.copy;
          status.textContent = '';
        }
      };

      const clearTimer = () => {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      };
      const resetSoon = (delay) => {
        clearTimer();
        timer = window.setTimeout(() => {
          timer = null;
          setState('idle');
        }, delay);
      };

      const onMouseDown = (event) => event.preventDefault();
      const onClick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (text === '') return;
        void writeTextToClipboard(text).then((result) => {
          setState(result && result.ok ? 'copied' : 'failed');
          resetSoon(result && result.ok ? 1600 : 2200);
        });
      };
      button.addEventListener('mousedown', onMouseDown);
      button.addEventListener('click', onClick);

      return {
        dom,
        contentDOM: code,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          text = updatedNode.textContent;
          return true;
        },
        stopEvent(event) {
          return event.target instanceof Node && controls.contains(event.target);
        },
        ignoreMutation(mutation) {
          return !(mutation.target instanceof Node && code.contains(mutation.target));
        },
        destroy() {
          clearTimer();
          button.removeEventListener('mousedown', onMouseDown);
          button.removeEventListener('click', onClick);
        },
      };
    };
  },
});
