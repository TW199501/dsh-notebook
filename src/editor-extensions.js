/**
 * TipTap extension set for the notebook editor.
 *
 * Kept in its own module so the prebuilt client bundle and the Node-side
 * round-trip check (`tools/check-editor.mjs`) share the exact same extension
 * configuration and Markdown tokenizers.
 */
import { generateHTML } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Table, TableRow, TableHeader, TableCell, renderTableToMarkdown } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Heading } from '@tiptap/extension-heading';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { NotebookCodeBlock } from './code-block-view.js';

/*
 * Official TipTap extensions whose syntax is not in CommonMark need custom
 * Markdown parse/render rules so they round-trip through .md files. The
 * tokenizers hand inner Markdown back to the lexer, so nested marks and
 * links survive a save → reload cycle:
 *   - text colour: <span style="color: #rrggbb">…</span>
 *   - sub/superscript: <sub>…</sub> / <sup>…</sup>
 *   - alignment: <p style="text-align: center">…</p> and <hN …>…</hN>
 * Highlight uses its built-in `==text==` syntax.
 */
const AlignedParagraph = Paragraph.extend({
  renderMarkdown(node, h) {
    const content = Array.isArray(node.content) ? node.content : [];
    if (content.length === 0) return '';
    const inner = h.renderChildren(content);
    const align = node.attrs?.textAlign;
    return align && align !== 'left' ? `<p style="text-align: ${align}">${inner}</p>` : inner;
  },
  parseMarkdown(token, h) {
    const align = token.textAlign || null;
    const content = h.parseInline(token.tokens || []);
    return h.createNode('paragraph', align ? { textAlign: align } : undefined, content);
  },
  markdownTokenizer: {
    name: 'alignedParagraph',
    level: 'block',
    start(src) {
      const match = /^<p style="text-align: [a-z]+">/m.exec(src);
      return match ? match.index : -1;
    },
    tokenize(src, _tokens, lexer) {
      const match = /^<p style="text-align: ([a-z]+)">([\s\S]*?)<\/p>[ \t]*(?:\n|$)/.exec(src);
      if (!match) return undefined;
      return { type: 'paragraph', raw: match[0], text: match[2], textAlign: match[1], tokens: lexer.inlineTokens(match[2]) };
    },
  },
});

const AlignedHeading = Heading.extend({
  renderMarkdown(node, h) {
    const level = Number(node.attrs?.level || 1);
    const inner = h.renderChildren(node.content || []);
    const align = node.attrs?.textAlign;
    return align && align !== 'left'
      ? `<h${level} style="text-align: ${align}">${inner}</h${level}>`
      : `${'#'.repeat(level)} ${inner}`;
  },
  parseMarkdown(token, h) {
    const level = Number(token.depth || 1);
    const align = token.textAlign || null;
    const content = h.parseInline(token.tokens || []);
    if (level < 1 || level > 6) return h.createNode('paragraph', align ? { textAlign: align } : undefined, content);
    return h.createNode('heading', align ? { level, textAlign: align } : { level }, content);
  },
  markdownTokenizer: {
    name: 'alignedHeading',
    level: 'block',
    start(src) {
      const match = /^<h[1-6] style="text-align: [a-z]+">/m.exec(src);
      return match ? match.index : -1;
    },
    tokenize(src, _tokens, lexer) {
      const match = /^<h([1-6]) style="text-align: ([a-z]+)">([\s\S]*?)<\/h\1>[ \t]*(?:\n|$)/.exec(src);
      if (!match) return undefined;
      return { type: 'heading', raw: match[0], text: match[3], depth: Number(match[1]), textAlign: match[2], tokens: lexer.inlineTokens(match[3]) };
    },
  },
});

const ColorMark = TextStyle.extend({
  // Lower priority than the Markdown-native marks (100) keeps the <span>
  // inside bold/italic/link delimiters when serialized.
  priority: 50,
  renderMarkdown(node, h) {
    const inner = h.renderChildren(node);
    const color = node.attrs?.color;
    return color ? `<span style="color: ${color}">${inner}</span>` : inner;
  },
  parseMarkdown(token, h) {
    return h.applyMark('textStyle', h.parseInline(token.tokens || []), { color: token.color });
  },
  markdownTokenizer: {
    name: 'colorSpan',
    level: 'inline',
    start(src) {
      return src.indexOf('<span style="color:');
    },
    tokenize(src, _tokens, lexer) {
      const match = /^<span style="color:\s*([^"]+?)\s*">/.exec(src);
      if (!match) return undefined;
      const open = match[0];
      let depth = 1;
      let pos = open.length;
      const tag = /<\/?span[^>]*>/g;
      tag.lastIndex = pos;
      let next;
      while ((next = tag.exec(src)) !== null) {
        if (next[0].startsWith('</')) {
          depth -= 1;
          if (depth === 0) {
            const inner = src.slice(pos, next.index);
            return {
              type: 'textStyle',
              raw: src.slice(0, next.index + next[0].length),
              text: inner,
              color: match[1],
              tokens: lexer.inlineTokens(inner),
            };
          }
        } else {
          depth += 1;
        }
      }
      return undefined;
    },
  },
});

function htmlInlineMark(extension, tag) {
  return extension.extend({
    priority: 50,
    renderMarkdown(node, h) {
      return `<${tag}>${h.renderChildren(node)}</${tag}>`;
    },
    parseMarkdown(token, h) {
      return h.applyMark(extension.name, h.parseInline(token.tokens || []));
    },
    markdownTokenizer: {
      name: `${tag}Mark`,
      level: 'inline',
      start(src) {
        return src.indexOf(`<${tag}>`);
      },
      tokenize(src, _tokens, lexer) {
        const open = `<${tag}>`;
        const close = `</${tag}>`;
        if (!src.startsWith(open)) return undefined;
        let depth = 1;
        let pos = open.length;
        while (pos <= src.length) {
          const nextOpen = src.indexOf(open, pos);
          const nextClose = src.indexOf(close, pos);
          if (nextClose === -1) return undefined;
          if (nextOpen !== -1 && nextOpen < nextClose) {
            depth += 1;
            pos = nextOpen + open.length;
            continue;
          }
          depth -= 1;
          if (depth === 0) {
            const inner = src.slice(open.length, nextClose);
            return { type: extension.name, raw: src.slice(0, nextClose + close.length), text: inner, tokens: lexer.inlineTokens(inner) };
          }
          pos = nextClose + close.length;
        }
        return undefined;
      },
    },
  });
}

const SubscriptMark = htmlInlineMark(Subscript, 'sub');
const SuperscriptMark = htmlInlineMark(Superscript, 'sup');

/** Markdown tables cannot express colspan/rowspan; such tables are saved as HTML. */
function tableHasMergedCells(node) {
  if (!node || !node.content) return false;
  let merged = false;
  node.content.forEach((row) => {
    if (!row.content) return;
    row.content.forEach((cell) => {
      const attrs = cell.attrs || {};
      if (Number(attrs.colspan || 1) > 1 || Number(attrs.rowspan || 1) > 1) merged = true;
    });
  });
  return merged;
}

/** TipTap is headless; every visible control is ours and follows DSH tokens. */
export function createEditorExtensions(t, options = {}) {
  let extensions = null;
  const NotebookTable = Table.extend({
    renderMarkdown(node, h) {
      if (!tableHasMergedCells(node)) return renderTableToMarkdown(node, h);
      // A GFM pipe table would drop the merge and shift cells left. An HTML
      // table keeps colspan/rowspan (the Markdown parser reads it back).
      try {
        const json = typeof node.toJSON === 'function' ? node.toJSON() : node;
        return `\n${generateHTML({ type: 'doc', content: [json] }, extensions)}\n\n`;
      } catch (error) {
        return renderTableToMarkdown(node, h);
      }
    },
  });
  extensions = [
    StarterKit.configure({
      heading: false,
      paragraph: false,
      codeBlock: false,
      link: { openOnClick: false, autolink: true, linkOnPaste: true },
    }),
    NotebookCodeBlock.configure({
      labels: {
        copy: t('codeBlockCopy'),
        copied: t('codeBlockCopied'),
        failed: t('codeBlockCopyFailed'),
        mermaidLabel: t('mermaidLabel'),
        mermaidLoading: t('mermaidLoading'),
        mermaidError: t('mermaidError'),
      },
      ...(typeof options.mermaidRenderer === 'function' ? { mermaidRenderer: options.mermaidRenderer } : {}),
    }),
    AlignedParagraph,
    AlignedHeading,
    TaskList,
    TaskItem.configure({ nested: true }),
    NotebookTable.configure({ resizable: true, cellMinWidth: 80 }),
    TableRow,
    TableHeader,
    TableCell,
    Highlight,
    ColorMark,
    Color,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    SubscriptMark,
    SuperscriptMark,
    Image.configure({ inline: false, allowBase64: true }),
    Placeholder.configure({ placeholder: t('editorPlaceholder') }),
    Markdown,
  ];
  return extensions;
}
