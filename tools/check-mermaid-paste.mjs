/**
 * Mermaid paste detector checks.
 *
 * These cover the plain-text cases handled in handlePaste: bare Mermaid,
 * unlabelled Mermaid fences, explicit mermaid fences, and the guards that
 * keep ordinary prose/code and explicitly-labelled non-Mermaid fences
 * untouched. The real handlePaste path is also exercised in the DSH app.
 */
import assert from 'node:assert/strict';
import { looksLikeMermaidSource, mermaidMarkdownForPastedText } from '../src/mermaid-detect.js';

const bareFlow = 'flowchart TD\n  A[開始] --> B[完成]';
assert.equal(looksLikeMermaidSource(bareFlow), true, 'bare flowchart with two lines is Mermaid');
assert.equal(looksLikeMermaidSource('flowchart TD'), false, 'a lone keyword is not enough');
assert.equal(looksLikeMermaidSource('flowchart diagrams are useful.\nThey explain steps.'), false, 'prose starting with flowchart is not Mermaid');
assert.equal(looksLikeMermaidSource('pie charts are round.\nThey have slices.'), false, 'prose starting with pie is not Mermaid');
assert.equal(looksLikeMermaidSource('gantt charts help.\nThey show time.'), false, 'prose starting with gantt is not Mermaid');
assert.equal(looksLikeMermaidSource('just some text\nwith another line'), false);
assert.equal(looksLikeMermaidSource(''), false);

// Other common diagram kinds (kind on the first line + at least one data line).
for (const firstLine of [
  'graph LR',
  'sequenceDiagram',
  'classDiagram',
  'classDiagram-v2',
  'stateDiagram-v2',
  'erDiagram',
  'gantt',
  'pie title Animals',
  'journey',
  'gitGraph',
  'mindmap',
  'timeline',
  'quadrantChart',
  'requirementDiagram',
  'C4Context',
  'sankey-beta',
  'xychart-beta',
  'block-beta',
  'kanban',
  'architecture-beta',
  'zenuml',
  'info',
  'venn-beta',
]) {
  assert.equal(looksLikeMermaidSource(`${firstLine}\n  second line`), true, `bare ${firstLine} is detected`);
}

// Optional Mermaid front matter, init comments, blank lines and CRLF.
const withFrontMatter = '---\ntitle: Demo\n---\n%%{init: {"theme":"dark"}}%%\nflowchart LR\n  A --> B';
assert.equal(looksLikeMermaidSource(withFrontMatter), true, 'front matter and %% comments before the diagram are allowed');
assert.equal(looksLikeMermaidSource('flowchart TD\r\n  A --> B\r\n'), true, 'CRLF is accepted');
assert.equal(looksLikeMermaidSource('\n\n  flowchart TD\n  A --> B\n'), true, 'leading blank lines are accepted');

// Bare Mermaid is wrapped in a mermaid fence.
assert.equal(
  mermaidMarkdownForPastedText(bareFlow),
  '```mermaid\nflowchart TD\n  A[開始] --> B[完成]\n```\n',
  'bare Mermaid becomes a mermaid code block',
);
assert.equal(mermaidMarkdownForPastedText('  \n' + bareFlow + '\n\n'), '```mermaid\nflowchart TD\n  A[開始] --> B[完成]\n```\n', 'outer blank lines are removed');

// A single unlabelled fence whose body is Mermaid gets the mermaid language.
assert.equal(
  mermaidMarkdownForPastedText('```\nflowchart TD\n  A --> B\n```\n'),
  '```mermaid\nflowchart TD\n  A --> B\n```\n',
  'an unlabelled Mermaid fence gets language mermaid',
);
assert.equal(
  mermaidMarkdownForPastedText('~~~\nflowchart TD\n  A --> B\n~~~'),
  '```mermaid\nflowchart TD\n  A --> B\n```\n',
  'tilde fences work too',
);
assert.equal(
  mermaidMarkdownForPastedText('```\r\nflowchart TD\r\n  A --> B\r\n```\r\n'),
  '```mermaid\nflowchart TD\n  A --> B\n```\n',
  'CRLF fenced input is normalized',
);

// Explicit fences stay as they are, and non-Mermaid blocks fall through.
assert.equal(mermaidMarkdownForPastedText('```mermaid\nflowchart TD\n  A --> B\n```\n'), '```mermaid\nflowchart TD\n  A --> B\n```\n', 'an explicit mermaid fence is handled');
assert.equal(mermaidMarkdownForPastedText('```js\nflowchart TD\n  A --> B\n```\n'), null, 'an explicitly-labelled non-Mermaid fence is not converted');
assert.equal(mermaidMarkdownForPastedText('```\nconst x = 1;\nconsole.log(x);\n```\n'), null, 'an unlabelled plain code fence is not converted');
assert.equal(mermaidMarkdownForPastedText('Here is a diagram:\n```mermaid\nflowchart TD\n  A --> B\n```\n'), null, 'mixed Markdown is left for the existing Markdown paste path');
assert.equal(mermaidMarkdownForPastedText('just some text\nwith another line'), null);
assert.equal(mermaidMarkdownForPastedText(''), null);

console.log('check-mermaid-paste: ok (bare Mermaid, unlabelled/explicit fences, non-Mermaid guards, front matter, CRLF)');
