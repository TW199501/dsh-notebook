/**
 * CodeBlock copy button checks (happy-dom + the real extension set).
 *
 * Verifies the custom codeBlock NodeView renders a real button inside the
 * editor DOM, copies only the code block's plain text, flips to the copied
 * (check) state and falls back to execCommand/textarea when the async
 * clipboard write is denied.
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
      /* navigator is provided by Node and is configured below */
    }
  }
}

let written = null;
let denyWrite = false;
const clipboard = {
  async writeText(text) {
    if (denyWrite) throw new Error('NotAllowedError');
    written = text;
  },
};
Object.defineProperty(globalThis.navigator, 'clipboard', { value: clipboard, configurable: true });

function makeEditor(markdown) {
  const editor = new Editor({ extensions: createEditorExtensions((key) => key), content: '' });
  editor.commands.setContent(markdown, { contentType: 'markdown' });
  return editor;
}

const markdown = '```js\nconst x = 1;\nconsole.log(x);\n```\n';
const editor = makeEditor(markdown);
const button = editor.view.dom.querySelector('.dsh-nb-codeCopy');
const status = editor.view.dom.querySelector('.dsh-nb-codeCopyStatus');
assert.ok(button, 'the codeBlock NodeView renders a copy button');
assert.ok(status, 'the NodeView includes a polite live region for copy feedback');
assert.equal(button.getAttribute('contenteditable'), 'false', 'the copy button is outside editable content');
assert.equal(button.getAttribute('aria-label'), 'codeBlockCopy', 'the idle button has a localised label');
assert.equal(button.dataset.state, 'idle');
assert.match(editor.view.dom.innerHTML, /<pre><code>/, 'the NodeView keeps a normal pre/code contentDOM');
assert.equal(editor.getMarkdown().startsWith('```js\nconst x = 1;'), true, 'code block Markdown still round-trips');

// A click copies exactly the code block's plain text and shows the copied state.
button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
assert.equal(written, 'const x = 1;\nconsole.log(x);');
assert.equal(button.dataset.state, 'copied');
assert.equal(button.getAttribute('aria-label'), 'codeBlockCopied');
assert.equal(status.textContent, 'codeBlockCopied');
assert.match(button.innerHTML, /M5 12\.5l4\.2 4\.2L19 7/, 'the button swaps to the check icon after copying');
assert.equal(editor.getMarkdown().startsWith('```js\nconst x = 1;'), true, 'copying does not change the document');

// The copied state returns to idle so the button can be used again.
await new Promise((resolve) => setTimeout(resolve, 1700));
assert.equal(button.dataset.state, 'idle');
assert.equal(button.getAttribute('aria-label'), 'codeBlockCopy');

// If the async clipboard API is denied, execCommand('copy') with a selected
// textarea is used and the button still reports success.
denyWrite = true;
let textareaValue = null;
const originalExec = document.execCommand;
document.execCommand = (command) => {
  if (command === 'copy') {
    const area = document.querySelector('textarea[readonly]');
    textareaValue = area ? area.value : null;
    return true;
  }
  return false;
};
button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
assert.equal(textareaValue, 'const x = 1;\nconsole.log(x);', 'fallback selects the code text in a textarea');
assert.equal(button.dataset.state, 'copied');
assert.equal(status.textContent, 'codeBlockCopied');

// When both paths fail the button must say so rather than silently doing nothing.
document.execCommand = () => false;
await new Promise((resolve) => setTimeout(resolve, 1700));
button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
assert.equal(button.dataset.state, 'failed');
assert.equal(button.getAttribute('aria-label'), 'codeBlockCopyFailed');
assert.equal(status.textContent, 'codeBlockCopyFailed');

document.execCommand = originalExec;
editor.destroy();
console.log('check-code-block-copy: ok (NodeView button, plain-text copy, copied/failed state, execCommand fallback)');
