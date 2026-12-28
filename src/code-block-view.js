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
import { renderMermaidDiagram } from './mermaid-render.js';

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

const DEFAULT_LABELS = {
  copy: 'Copy code',
  copied: 'Copied',
  failed: 'Copy failed',
  mermaidLabel: 'Mermaid diagram',
  mermaidLoading: 'Rendering Mermaid diagram…',
  mermaidError: 'Could not render Mermaid diagram',
};

function codeLanguage(node) {
  const language = node?.attrs?.language;
  return typeof language === 'string' ? language.toLowerCase() : '';
}

export const NotebookCodeBlock = CodeBlock.extend({
  addOptions() {
    return { ...this.parent?.(), labels: DEFAULT_LABELS, mermaidRenderer: renderMermaidDiagram };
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

      const preview = document.createElement('div');
      preview.className = 'dsh-nb-mermaidPreview';
      preview.contentEditable = 'false';
      preview.hidden = true;
      preview.dataset.state = 'idle';
      const diagram = document.createElement('div');
      diagram.className = 'dsh-nb-mermaidDiagram';
      diagram.setAttribute('role', 'img');
      diagram.setAttribute('aria-label', labels.mermaidLabel);
      const mermaidStatus = document.createElement('p');
      mermaidStatus.className = 'dsh-nb-mermaidStatus';
      mermaidStatus.setAttribute('role', 'status');
      mermaidStatus.setAttribute('aria-live', 'polite');
      preview.append(diagram, mermaidStatus);
      dom.append(controls, pre, preview);

      let text = node.textContent;
      let timer = null;
      let language = codeLanguage(node);
      let mermaidToken = 0;
      let mermaidTimer = null;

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

      const hideMermaid = () => {
        if (mermaidTimer !== null) {
          window.clearTimeout(mermaidTimer);
          mermaidTimer = null;
        }
        ++mermaidToken;
        preview.hidden = true;
        preview.dataset.state = 'idle';
        diagram.replaceChildren();
        mermaidStatus.textContent = '';
      };

      const renderMermaid = () => {
        mermaidTimer = null;
        if (language !== 'mermaid' || text.trim() === '') return;
        const token = ++mermaidToken;
        const source = text;
        preview.hidden = false;
        preview.dataset.state = 'loading';
        diagram.replaceChildren();
        mermaidStatus.textContent = labels.mermaidLoading;
        const renderer =
          typeof extension.options.mermaidRenderer === 'function'
            ? extension.options.mermaidRenderer
            : renderMermaidDiagram;
        void Promise.resolve()
          .then(() => renderer(source))
          .then((result) => {
            if (token !== mermaidToken) return;
            if (result && result.ok === true && typeof result.svg === 'string') {
              diagram.innerHTML = result.svg;
              preview.dataset.state = 'ready';
              mermaidStatus.textContent = '';
            } else {
              diagram.replaceChildren();
              preview.dataset.state = 'error';
              const detail = typeof result?.error === 'string' ? result.error : '';
              mermaidStatus.textContent = labels.mermaidError + (detail ? ': ' + detail : '');
            }
          })
          .catch((error) => {
            if (token !== mermaidToken) return;
            diagram.replaceChildren();
            preview.dataset.state = 'error';
            mermaidStatus.textContent = labels.mermaidError + ': ' + String(error?.message ?? error ?? '');
          });
      };

      const scheduleMermaid = (delay) => {
        if (mermaidTimer !== null) {
          window.clearTimeout(mermaidTimer);
          mermaidTimer = null;
        }
        ++mermaidToken;
        if (language !== 'mermaid' || text.trim() === '') {
          preview.hidden = true;
          preview.dataset.state = 'idle';
          diagram.replaceChildren();
          mermaidStatus.textContent = '';
          return;
        }
        const token = mermaidToken;
        mermaidTimer = window.setTimeout(() => {
          mermaidTimer = null;
          if (token === mermaidToken) renderMermaid();
        }, delay);
      };

      if (language === 'mermaid') scheduleMermaid(0);

      return {
        dom,
        contentDOM: code,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          text = updatedNode.textContent;
          const nextLanguage = codeLanguage(updatedNode);
          const languageChanged = nextLanguage !== language;
          language = nextLanguage;
          if (language === 'mermaid') {
            scheduleMermaid(languageChanged ? 0 : 400);
          } else if (languageChanged) {
            hideMermaid();
          }
          return true;
        },
        stopEvent(event) {
          return (
            event.target instanceof Node &&
            (controls.contains(event.target) || preview.contains(event.target))
          );
        },
        ignoreMutation(mutation) {
          return !(mutation.target instanceof Node && code.contains(mutation.target));
        },
        destroy() {
          clearTimer();
          hideMermaid();
          button.removeEventListener('mousedown', onMouseDown);
          button.removeEventListener('click', onClick);
        },
      };
    };
  },
});
