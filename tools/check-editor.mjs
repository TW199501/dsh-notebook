/**
 * Round-trip checks for the TipTap editor configuration.
 *
 * Uses happy-dom (devDependency) to instantiate the real extension set from
 * `src/editor-extensions.js` in Node. Verifies that every mark/attribute the
 * toolbar can create survives Markdown save → reload, and that nested marks
 * stay intact inside colour, sub/sup and aligned blocks.
 */
import { Window } from 'happy-dom';
import assert from 'node:assert';
import { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { createEditorExtensions } from '../src/editor-extensions.js';

const window = new Window({ url: 'https://localhost/' });
const globals = [
  'window', 'document', 'HTMLElement', 'Node', 'Element', 'Text', 'DOMParser',
  'MutationObserver', 'getComputedStyle', 'CustomEvent', 'Event', 'KeyboardEvent',
  'MouseEvent', 'Selection', 'Range',
];
for (const name of globals) {
  const value = name === 'window' ? window : (window[name] ?? window.document?.[name]);
  if (value !== undefined) {
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    } catch {
      /* read-only globals (navigator) are not needed by the editor */
    }
  }
}

const t = (key) => key;
const editor = new Editor({
  extensions: createEditorExtensions(t),
  content: '',
});

function roundTrip(markdown, label) {
  editor.commands.setContent(markdown, { contentType: 'markdown' });
  const first = editor.getMarkdown();
  const json = editor.getJSON();
  editor.commands.setContent(first, { contentType: 'markdown' });
  const second = editor.getMarkdown();
  assert.equal(second, first, `${label}: Markdown round-trip is stable`);
  return { first, json };
}

// 1. Core Markdown stays intact.
{
  const source = '# Title\n\nA **bold** and *italic* line with `code`.\n\n- one\n- two\n\n```js\nconsole.log(1)\n```\n';
  const { first } = roundTrip(source, 'core');
  assert.match(first, /^# Title\n/);
  assert.match(first, /\*\*bold\*\*/);
  assert.match(first, /```js/);
}

// 2. Built-in highlight syntax.
{
  const { first, json } = roundTrip('A ==marked== word.', 'highlight');
  assert.equal(first, 'A ==marked== word.');
  assert.equal(json.content[0].content[1].marks[0].type, 'highlight');
}

// 3. Text colour survives, including nested bold.
{
  const { first, json } = roundTrip('<span style="color: #dc2626">red</span> and **<span style="color: #2563eb">blue bold</span>**', 'color');
  assert.match(first, /<span style="color: #dc2626">red<\/span>/);
  assert.match(first, /<span style="color: #2563eb">blue bold<\/span>/);
  const marks = json.content[0].content.map((node) => (node.marks || []).map((mark) => mark.type).join('+'));
  assert.ok(marks.includes('bold+textStyle'), 'bold and colour coexist on one text node');
}

// 4. Subscript / superscript.
{
  const { first } = roundTrip('H<sub>2</sub>O and x<sup>2</sup>', 'sub/sup');
  assert.equal(first, 'H<sub>2</sub>O and x<sup>2</sup>');
}

// 5. Alignment with nested Markdown.
{
  const paragraph = roundTrip('<p style="text-align: center">**bold** center</p>', 'align paragraph');
  assert.equal(paragraph.first, '<p style="text-align: center">**bold** center</p>');
  assert.equal(paragraph.json.content[0].attrs.textAlign, 'center');
  assert.equal(paragraph.json.content[0].content[0].marks[0].type, 'bold');
  const heading = roundTrip('<h2 style="text-align: right">**Right** heading</h2>', 'align heading');
  assert.match(heading.first, /^<h2 style="text-align: right">\*\*Right\*\* heading<\/h2>/);
}

// 6. Commands exposed by the toolbar.
{
  editor.commands.setContent('hello world', { contentType: 'markdown' });
  editor.commands.selectAll();
  editor.commands.setColor('#16a34a');
  assert.match(editor.getMarkdown(), /<span style="color: #16a34a">hello world<\/span>/);
  editor.commands.unsetColor();
  editor.commands.toggleHighlight();
  assert.match(editor.getMarkdown(), /==hello world==/);
  editor.commands.toggleHighlight();
  editor.commands.setTextAlign('center');
  assert.match(editor.getMarkdown(), /^<p style="text-align: center">/);
  editor.commands.unsetTextAlign();
  editor.commands.toggleSuperscript();
  assert.match(editor.getMarkdown(), /<sup>hello world<\/sup>/);
  editor.commands.toggleSuperscript();
  editor.commands.toggleSubscript();
  assert.match(editor.getMarkdown(), /<sub>hello world<\/sub>/);
  editor.commands.toggleSubscript();
  editor.commands.clearNodes();
  editor.commands.unsetAllMarks();
  assert.equal(editor.getMarkdown(), 'hello world');
}

// 7. Table insert, context-menu commands and markdown round-trip.
{
  editor.commands.setContent('', { contentType: 'markdown' });
  editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
  const out = editor.getMarkdown();
  assert.match(out, /\|.*\|/, 'inserted table serializes as a Markdown table');
  editor.commands.setContent(out, { contentType: 'markdown' });
  assert.equal(editor.getMarkdown(), out, 'table Markdown round-trip is stable');
  // Every context-menu command exists and row/column edits change the table.
  for (const name of ['addRowBefore', 'addRowAfter', 'addColumnBefore', 'addColumnAfter', 'deleteRow', 'deleteColumn', 'deleteTable', 'mergeCells', 'splitCell', 'toggleHeaderRow']) {
    assert.equal(typeof editor.commands[name], 'function', `table command ${name} is available`);
  }
  editor.commands.setTextSelection(4); // inside the first cell
  assert.equal(editor.isActive('table'), true);
  editor.commands.addRowAfter();
  assert.equal(editor.getJSON().content[0].content.length, 3, 'addRowAfter adds a row');
  editor.commands.deleteRow();
  assert.equal(editor.getJSON().content[0].content.length, 2, 'deleteRow removes a row');
  editor.commands.addColumnAfter();
  assert.equal(editor.getJSON().content[0].content[0].content.length, 3, 'addColumnAfter adds a column');
  editor.commands.deleteColumn();
  assert.equal(editor.getJSON().content[0].content[0].content.length, 2, 'deleteColumn removes a column');
  // A CellSelection can merge two adjacent cells and split the merged cell again.
  {
    const cells = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') cells.push(pos);
    });
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0], cells[1])));
    assert.equal(editor.can().mergeCells(), true, 'mergeCells is available for a multi-cell selection');
    assert.equal(editor.commands.mergeCells(), true, 'mergeCells merges the selected cells');
    let merged = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') merged += 1;
    });
    assert.equal(merged, 3, 'two adjacent cells merge into one');
    const mergedMd = editor.getMarkdown();
    assert.match(mergedMd, /<table[\s>]/, 'merged tables serialize as HTML');
    assert.match(mergedMd, /colspan="2"/, 'merged table HTML keeps colspan');
    editor.commands.setContent(mergedMd, { contentType: 'markdown' });
    let mergedAfter = 0;
    let span = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') mergedAfter += 1;
      if (node.attrs && Number(node.attrs.colspan) === 2) span += 1;
    });
    assert.equal(mergedAfter, 3, 'reloading the HTML table keeps three cells');
    assert.equal(span, 1, 'reloaded merged cell keeps colspan=2');
    let firstCell = -1;
    editor.state.doc.descendants((node, pos) => {
      if (firstCell === -1 && (node.type.name === 'tableCell' || node.type.name === 'tableHeader')) firstCell = pos;
    });
    editor.commands.setTextSelection(firstCell + 2);
    assert.equal(editor.commands.splitCell(), true, 'splitCell can split the merged cell');
    let split = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') split += 1;
    });
    assert.equal(split, 4, 'splitCell restores two cells');
  }
  const headerBefore = editor.isActive('tableHeader');
  editor.commands.toggleHeaderRow();
  assert.notEqual(editor.isActive('tableHeader'), headerBefore, 'toggleHeaderRow flips the header row');
  editor.commands.deleteTable();
  assert.equal(editor.getJSON().content.some((node) => node.type === 'table'), false, 'deleteTable removes the table');
}

editor.destroy();
console.log('check-editor: ok (Markdown round-trip for core, highlight, colour, sub/sup, alignment, tables)');
