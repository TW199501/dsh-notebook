/**
 * Lightweight Mermaid paste detection.
 *
 * The official TipTap Diagrams extension can detect pasted Mermaid, but it is
 * an alpha pilot package from Tiptap's private registry. These helpers cover
 * the common plain-text cases for our own Mermaid CodeBlock preview:
 *   - bare Mermaid source (kind on the first meaningful line, 2+ lines)
 *   - a fenced block whose language is missing but whose body is Mermaid
 *   - a block already fenced as ```mermaid
 * Explicitly-labelled non-Mermaid fences are never converted.
 */

const MERMAID_START_PATTERNS = [
  /^(?:flowchart(?:-elk)?|graph)(?:\s+(?:TD|TB|BT|RL|LR))?(?:\s*;.*)?$/i,
  /^(?:sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|quadrantChart|requirement(?:Diagram)?|kanban|zenuml)\s*$/,
  /^gantt(?:\s+title\b.*)?\s*$/,
  /^pie(?:\s+showData)?(?:\s+title\b.*)?\s*$/,
  /^journey(?:\s+title\b.*)?\s*$/,
  /^mindmap\s*$/,
  /^timeline(?:\s+title\b.*)?\s*$/,
  /^gitGraph\b/,
  /^C4(?:Context|Container|Component|Dynamic|Deployment)\s*$/,
  /^(?:sankey|xychart|block|packet|radar|treemap|architecture|ishikawa)(?:-beta)?\b/,
  /^(?:info|venn|railroad(?:-ebnf|-abnf|-peg)?|eventmodeling|treeView|swimlane|usecase|json|yaml|agentflow|wardley|cynefin)(?:-beta)?\s*$/,
];

function normalized(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

/**
 * True when the text starts with a Mermaid diagram declaration and contains
 * more than a single line (so a prose sentence beginning with "pie" is not
 * mistaken for a diagram). Optional Mermaid front matter and `%%` comments
 * before the declaration are allowed.
 */
export function looksLikeMermaidSource(text) {
  const lines = normalized(text).split('\n');
  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start += 1;
  let body = lines.slice(start);

  if (body[0]?.trim() === '---') {
    const end = body.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (end < 0) return false;
    body = body.slice(end + 1);
  }

  const meaningful = body
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('%%'));
  if (meaningful.length < 2) return false;
  return MERMAID_START_PATTERNS.some((pattern) => pattern.test(meaningful[0]));
}

/**
 * Return a Markdown ```mermaid fence when the pasted text should become a
 * Mermaid diagram, otherwise null.
 *
 * Handles bare Mermaid, a single unlabelled fence around Mermaid, and an
 * existing ```mermaid fence. Fences with any other explicit language and
 * Markdown with surrounding prose fall through to the normal paste path.
 */
export function mermaidMarkdownForPastedText(text) {
  const raw = normalized(text);
  const lines = raw.split('\n');
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && lines[end - 1].trim() === '') end -= 1;
  if (start >= end) return null;

  const open = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/.exec(lines[start]);
  if (open) {
    const marker = open[1][0];
    let close = -1;
    for (let index = end - 1; index > start; index -= 1) {
      const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[index]);
      if (m && m[1][0] === marker && m[1].length >= open[1].length) {
        close = index;
        break;
      }
    }
    if (close < 0) return null;
    if (lines.slice(close + 1, end).some((line) => line.trim() !== '')) return null;
    const language = open[2].toLowerCase();
    const body = lines.slice(start + 1, close).join('\n').replace(/\n+$/u, '');
    if (language === 'mermaid' || (language === '' && looksLikeMermaidSource(body))) {
      return '```mermaid\n' + body + '\n```\n';
    }
    return null;
  }

  if (looksLikeMermaidSource(raw)) {
    return '```mermaid\n' + lines.slice(start, end).join('\n') + '\n```\n';
  }
  return null;
}

/**
 * Handle a paste that lands inside an existing code block.
 *
 * When the block has no language and is empty (or entirely selected) and the
 * pasted text looks like Mermaid, replace its content and mark it `mermaid`
 * in one transaction so the NodeView renders it. Returns true when handled;
 * false leaves the paste to the editor's normal behaviour.
 */
export function tryPasteMermaidIntoCodeBlock(view, text) {
  const { state } = view;
  const from = state.selection.$from;
  if (from.parent.type.name !== 'codeBlock') return false;
  if (from.parent.attrs.language) return false;

  const blockStart = from.start(from.depth);
  const blockEnd = from.end(from.depth);
  const wholeBlockSelected =
    state.selection.from === blockStart && state.selection.to === blockEnd;
  if (from.parent.content.size > 0 && !wholeBlockSelected) return false;
  if (!looksLikeMermaidSource(text)) return false;

  const blockPos = from.before(from.depth);
  const tr = state.tr.insertText(text, state.selection.from, state.selection.to);
  tr.setNodeMarkup(blockPos, undefined, { ...from.parent.attrs, language: 'mermaid' });
  view.dispatch(tr.scrollIntoView());
  return true;
}
