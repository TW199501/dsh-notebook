/**
 * Mermaid CodeBlock preview checks (happy-dom + the real extension set).
 *
 * The actual Mermaid engine is injected as a fake renderer here; the real
 * engine is exercised in the DSH app. This covers the NodeView wiring:
 * only ```mermaid blocks render, SVG is inserted below the code, errors are
 * exposed, edits re-render after the debounce, and non-mermaid blocks stay
 * plain code blocks.
 */
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Editor } from '@tiptap/core';
import { createEditorExtensions } from '../src/editor-extensions.js';

const window = new Window({ url: 'https://localhost/' });
for (const name of [
  'window', 'document', 'HTMLElement', 'Node', 'Element', 'Text', 'DOMParser',
  'MutationObserver', 'getComputedStyle', 'CustomEvent', 'Event', 'KeyboardEvent',
  'MouseEvent', 'Selection', 'Range', 'DataTransfer', 'ClipboardEvent',
]) {
  const value = name === 'window' ? window : (window[name] ?? window.document?.[name]);
  if (value !== undefined) {
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    } catch {
      /* navigator is provided by Node */
    }
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeEditor(markdown, renderer) {
  const calls = [];
  const editor = new Editor({
    extensions: createEditorExtensions((key) => key, {
      mermaidRenderer: (source) => {
        calls.push(source);
        return renderer(source, calls.length);
      },
    }),
    content: '',
  });
  editor.commands.setContent(markdown, { contentType: 'markdown' });
  return { editor, calls };
}

const okRenderer = async () => ({
  ok: true,
  svg: '<svg data-testid="mermaid-diagram" viewBox="0 0 10 10"><text>diagram</text></svg>',
  diagramType: 'flowchart-v2',
});

// --- A ```mermaid block renders below the code block -------------------------
{
  const { editor, calls } = makeEditor('```mermaid\nflowchart TD\n  A --> B\n```\n', okRenderer);
  await wait(40);
  assert.deepEqual(calls, ['flowchart TD\n  A --> B']);
  const preview = editor.view.dom.querySelector('.dsh-nb-mermaidPreview');
  const diagram = editor.view.dom.querySelector('.dsh-nb-mermaidDiagram');
  const status = editor.view.dom.querySelector('.dsh-nb-mermaidStatus');
  assert.ok(preview, 'a Mermaid preview container exists');
  assert.equal(preview.hidden, false, 'the preview is visible after rendering');
  assert.equal(preview.getAttribute('contenteditable'), 'false');
  assert.equal(preview.dataset.state, 'ready');
  assert.equal(diagram.getAttribute('role'), 'img');
  assert.equal(diagram.getAttribute('aria-label'), 'mermaidLabel');
  assert.ok(diagram.querySelector('svg[data-testid="mermaid-diagram"]'), 'the rendered SVG is inserted');
  assert.equal(status.textContent, '');
  assert.ok(editor.view.dom.querySelector('.dsh-nb-codeCopy'), 'the copy button also exists on Mermaid blocks');
  assert.match(editor.getMarkdown(), /^```mermaid\nflowchart TD/);
  editor.destroy();
}

// --- Non-mermaid blocks never call the renderer --------------------------------
{
  const { editor, calls } = makeEditor('```js\nconst x = 1;\n```\n', okRenderer);
  await wait(40);
  assert.equal(calls.length, 0, 'a js block does not invoke Mermaid');
  const preview = editor.view.dom.querySelector('.dsh-nb-mermaidPreview');
  assert.equal(preview.hidden, true);
  editor.destroy();
}

// --- A render error shows an alert-ish status instead of a broken SVG ----------
{
  const { editor } = makeEditor('```mermaid\nflowchart TD\n  A -->\n```\n', async () => ({
    ok: false,
    error: 'Parse error on line 2',
  }));
  await wait(40);
  const preview = editor.view.dom.querySelector('.dsh-nb-mermaidPreview');
  const status = editor.view.dom.querySelector('.dsh-nb-mermaidStatus');
  assert.equal(preview.hidden, false);
  assert.equal(preview.dataset.state, 'error');
  assert.match(status.textContent, /^mermaidError: Parse error on line 2$/);
  assert.equal(preview.querySelector('.dsh-nb-mermaidDiagram').children.length, 0);
  editor.destroy();
}

// --- Editing a Mermaid block re-renders after the 400ms debounce -------------
{
  const { editor, calls } = makeEditor('```mermaid\nflowchart TD\n  A --> B\n```\n', okRenderer);
  await wait(40);
  assert.equal(calls.length, 1);
  editor.view.dispatch(editor.state.tr.insertText('%% edited\n', 1));
  await wait(120);
  assert.equal(calls.length, 1, 'no render while still inside the debounce window');
  await wait(380);
  assert.equal(calls.length, 2, 'the edited block is rendered once after the debounce');
  assert.equal(calls[1], '%% edited\nflowchart TD\n  A --> B');
  assert.equal(editor.view.dom.querySelector('.dsh-nb-mermaidPreview').dataset.state, 'ready');
  editor.destroy();
}

// --- Switching a code block's language to mermaid starts rendering -------------
{
  const { editor, calls } = makeEditor('```js\nflowchart TD\n  A --> B\n```\n', okRenderer);
  await wait(20);
  assert.equal(calls.length, 0);
  editor.commands.updateAttributes('codeBlock', { language: 'mermaid' });
  await wait(40);
  assert.equal(calls.length, 1);
  assert.equal(editor.view.dom.querySelector('.dsh-nb-mermaidPreview').hidden, false);
  editor.destroy();
}

console.log('check-mermaid: ok (mermaid-only preview, SVG insertion, error state, debounced rerender, language switch)');
