/**
 * Clipboard checks for the table context menu.
 *
 * Uses happy-dom + the real TipTap extension set. A fake async Clipboard API
 * stores both flavours so the copy → system clipboard → paste round trip is
 * exercised without a browser: single-cell text, multi-cell table → table,
 * TSV for spreadsheet apps, cut keeping the table shape, plain-text paste and
 * the disabled menu state with a collapsed caret.
 */
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { createEditorExtensions } from '../src/editor-extensions.js';
import {
  clipboardMenuDisabled,
  clipboardShortcut,
  isApplePlatform,
  serializeClipboardPayload,
  copyEditorSelection,
  cutEditorSelection,
  pasteFromClipboard,
} from '../src/clipboard.js';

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
      /* read-only globals (navigator) are left in place */
    }
  }
}

/** Minimal ClipboardItem: the async clipboard API only needs types + getType. */
class FakeClipboardItem {
  constructor(parts) {
    this.parts = parts;
    this.types = Object.keys(parts);
  }
  async getType(type) {
    return this.parts[type];
  }
}
globalThis.ClipboardItem = FakeClipboardItem;

const clipboard = {
  html: '',
  text: '',
  deny: false,
  writes: 0,
  async write(items) {
    if (clipboard.deny) throw new Error('NotAllowedError');
    const item = items[0];
    for (const type of item.types) {
      const value = await (await item.getType(type)).text();
      if (type === 'text/html') clipboard.html = value;
      if (type === 'text/plain') clipboard.text = value;
    }
    clipboard.writes += 1;
  },
  async read() {
    if (clipboard.deny) throw new Error('NotAllowedError');
    if (clipboard.html === '' && clipboard.text === '') return [];
    const types = [];
    if (clipboard.html !== '') types.push('text/html');
    if (clipboard.text !== '') types.push('text/plain');
    return [
      {
        types,
        async getType(type) {
          const value = type === 'text/html' ? clipboard.html : clipboard.text;
          return new Blob([value], { type });
        },
      },
    ];
  },
  async readText() {
    if (clipboard.deny) throw new Error('NotAllowedError');
    return clipboard.text;
  },
};
Object.defineProperty(globalThis.navigator, 'clipboard', { value: clipboard, configurable: true });

function makeEditor(markdown = '') {
  const editor = new Editor({ extensions: createEditorExtensions((key) => key), content: '' });
  if (markdown !== '') editor.commands.setContent(markdown, { contentType: 'markdown' });
  return editor;
}

function cellPositions(editor) {
  const positions = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') positions.push(pos);
  });
  return positions;
}

function selectCells(editor, first, last = first) {
  const cells = cellPositions(editor);
  editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[first], cells[last])));
}

function textPosition(editor, text) {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text === text) found = pos;
  });
  assert.ok(found >= 0, `text ${JSON.stringify(text)} was not found in the document`);
  return found;
}

function rowsOf(editor) {
  const table = editor.state.doc.firstChild;
  assert.equal(table.type.name, 'table');
  return table.content.content;
}

function cellTexts(row) {
  return row.content.content.map((cell) => cell.textContent.trim());
}

// --- Platform shortcut hints and the disabled state -----------------------------
assert.equal(isApplePlatform({ platform: 'MacIntel' }), true);
assert.equal(isApplePlatform({ platform: 'Win32' }), false);
assert.equal(clipboardShortcut('cut', true), '⌘X');
assert.equal(clipboardShortcut('copy', true), '⌘C');
assert.equal(clipboardShortcut('paste', true), '⌘V');
assert.equal(clipboardShortcut('pastePlain', true), '⌘⇧V');
assert.equal(clipboardShortcut('cut', false), 'Ctrl+X');
assert.equal(clipboardShortcut('copy', false), 'Ctrl+C');
assert.equal(clipboardShortcut('paste', false), 'Ctrl+V');
assert.equal(clipboardShortcut('pastePlain', false), 'Ctrl+Shift+V');

const menuEditor = makeEditor('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
assert.deepEqual(clipboardMenuDisabled(menuEditor.state), { cut: true, copy: true, paste: false, pastePlain: false }, 'cut/copy are disabled with a collapsed caret');
menuEditor.commands.setTextSelection({ from: textPosition(menuEditor, 'A'), to: textPosition(menuEditor, 'A') + 1 });
assert.deepEqual(clipboardMenuDisabled(menuEditor.state), { cut: false, copy: false, paste: false, pastePlain: false }, 'cut/copy enable once text is selected');
selectCells(menuEditor, 0, 3);
assert.equal(clipboardMenuDisabled(menuEditor.state).copy, false, 'multi-cell selection also enables copy');
menuEditor.commands.setTextSelection(4);
menuEditor.destroy();

// --- Single-cell text: copy text/html + text/plain, paste into another cell ----
{
  clipboard.html = '';
  clipboard.text = '';
  const editor = makeEditor('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  const a = textPosition(editor, 'A');
  editor.commands.setTextSelection({ from: a, to: a + 1 });
  const copied = await copyEditorSelection(editor);
  assert.equal(copied.ok, true);
  assert.equal(copied.method, 'navigator.clipboard.write');
  assert.equal(clipboard.text, 'A', 'plain text flavour holds the selected text');
  assert.match(clipboard.html, /<p[^>]*>A<\/p>/, 'html flavour holds the selected prose');
  assert.equal(editor.state.doc.textContent.includes('A'), true, 'copy does not modify the document');

  const b = textPosition(editor, 'B');
  editor.commands.setTextSelection(b + 1);
  const pasted = await pasteFromClipboard(editor);
  assert.equal(pasted.ok, true);
  assert.equal(pasted.handled, true);
  assert.deepEqual(cellTexts(rowsOf(editor)[0]), ['A', 'BA'], 'the copied text lands after the caret in the other cell');
  assert.equal(rowsOf(editor).length, 2, 'pasting text does not add rows');
  editor.destroy();
}

// --- Multi-cell CellSelection: table → table, and TSV for external apps ---------
{
  clipboard.html = '';
  clipboard.text = '';
  const source = makeEditor('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  selectCells(source, 0, 3);
  const payload = serializeClipboardPayload(source.view);
  assert.equal(payload.text, 'A\tB\n1\t2', 'plain text of a CellSelection is tab-separated rows');
  assert.match(payload.html, /<table/, 'html flavour keeps the table structure');
  assert.match(payload.html, /data-pm-slice/, 'html keeps the ProseMirror slice marker');
  const copied = await copyEditorSelection(source);
  assert.equal(copied.ok, true);
  assert.equal(clipboard.text, 'A\tB\n1\t2');
  assert.equal(source.getMarkdown().includes('1'), true, 'copy leaves the source table intact');

  const target = makeEditor('| X | Y | Z |\n| --- | --- | --- |\n| a | b | c |\n| d | e | f |\n');
  target.commands.setTextSelection(3); // inside the first cell
  const pasted = await pasteFromClipboard(target);
  assert.equal(pasted.ok, true);
  assert.equal(pasted.handled, true);
  const rows = rowsOf(target);
  assert.equal(rows.length, 3, 'pasting a 2×2 cell selection keeps the target row count');
  assert.deepEqual(rows.map(cellTexts), [
    ['A', 'B', 'Z'],
    ['1', '2', 'c'],
    ['d', 'e', 'f'],
  ], 'cells fill from the current cell while the rest of the target table stays');
  source.destroy();
  target.destroy();
}

// --- Cut a multi-cell selection: clear contents only, never rows/columns -------
{
  clipboard.html = '';
  clipboard.text = '';
  const editor = makeEditor('| A | B | C |\n| --- | --- | --- |\n| D | E | F |\n| G | H | I |\n');
  selectCells(editor, 1, 5); // B C / E F
  const beforeRows = rowsOf(editor).length;
  const beforeCols = rowsOf(editor)[0].childCount;
  const result = await cutEditorSelection(editor);
  assert.equal(result.ok, true);
  assert.equal(clipboard.text, 'B\tC\nE\tF', 'cut copied the selected cells as TSV first');
  const rows = rowsOf(editor);
  assert.equal(rows.length, beforeRows, 'cut keeps the number of rows');
  assert.equal(rows.every((row) => row.childCount === beforeCols), true, 'cut keeps the number of columns');
  assert.deepEqual(rows.map(cellTexts), [
    ['A', '', ''],
    ['D', '', ''],
    ['G', 'H', 'I'],
  ], 'only the selected cells are emptied');
  assert.equal(clipboard.text.includes('G'), false, 'the unselected cells were not copied');
  editor.destroy();
}

// --- Plain-text paste drops formatting --------------------------------------
{
  clipboard.html = '<p><strong>Bold</strong> and <em>italic</em></p>';
  clipboard.text = 'Bold and italic';
  const editor = makeEditor('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  const a = textPosition(editor, 'A');
  editor.commands.setTextSelection(a + 1);
  const result = await pasteFromClipboard(editor, { plain: true });
  assert.equal(result.ok, true);
  assert.equal(cellTexts(rowsOf(editor)[0])[0], 'ABold and italic');
  let marks = 0;
  editor.state.doc.descendants((node) => { marks += (node.marks || []).length; });
  assert.equal(marks, 0, 'plain-text paste inserted no marks');
  editor.destroy();
}

// --- Empty and unreadable clipboard produce explicit reasons, never throws -----
{
  clipboard.html = '';
  clipboard.text = '';
  const editor = makeEditor('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  editor.commands.setTextSelection(4);
  const empty = await pasteFromClipboard(editor);
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty');
  clipboard.deny = true;
  const denied = await pasteFromClipboard(editor);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'denied');
  clipboard.deny = false;
  editor.destroy();
}

console.log('check-clipboard: ok (shortcut hints, disabled menu state, text copy/paste, multi-cell table paste, TSV, cut keeps shape, plain-text paste, empty/denied clipboard)');
