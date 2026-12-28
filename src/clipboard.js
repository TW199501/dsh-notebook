/**
 * Shared clipboard helpers for the notebook editor context menu.
 *
 * Copy follows ProseMirror's own copy handler: `EditorView.serializeForClipboard`
 * serializes the current slice (including `transformCopied` and the
 * `data-pm-slice` marker) and we put both `text/html` and `text/plain` on the
 * clipboard. For a ProseMirror `CellSelection` the plain-text flavour is TSV so
 * spreadsheet apps line up rows and columns.
 *
 * Paste is deliberately not parsed here: a synthetic `paste` event with the
 * clipboard's own flavours is dispatched on the editor DOM, so ProseMirror's
 * paste pipeline (transformPasted, handlePaste, the table editing plugin's
 * multi-cell insertion) runs exactly as it does for ⌘V / Ctrl+V.
 */
import { CellSelection } from '@tiptap/pm/tables';

const SHORTCUTS = {
  apple: { cut: '⌘X', copy: '⌘C', paste: '⌘V', pastePlain: '⌘⇧V' },
  other: { cut: 'Ctrl+X', copy: 'Ctrl+C', paste: 'Ctrl+V', pastePlain: 'Ctrl+Shift+V' },
};

/** True on macOS and other Apple platforms (where the ⌘ glyph belongs). */
export function isApplePlatform(source = typeof navigator === 'undefined' ? null : navigator) {
  if (source === null || source === undefined) return false;
  const platform = source.userAgentData?.platform || source.platform || source.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(String(platform));
}

/** Shortcut hint for a clipboard menu item, following the current platform. */
export function clipboardShortcut(action, apple = isApplePlatform()) {
  return (apple ? SHORTCUTS.apple : SHORTCUTS.other)[action] ?? '';
}

/** Cut/Copy need a non-empty selection (a collapsed caret is not enough). */
export function hasClipboardSelection(state) {
  return Boolean(state?.selection && !state.selection.empty);
}

/**
 * Disabled flags for the four clipboard menu items. Cut/Copy are greyed out
 * without a non-empty selection; Paste stays clickable because clipboard state
 * is only knowable after asking for permission in the click handler.
 */
export function clipboardMenuDisabled(state) {
  const noSelection = !hasClipboardSelection(state);
  return { cut: noSelection, copy: noSelection, paste: false, pastePlain: false };
}

function cellText(cell) {
  const blocks = Array.from(cell.children);
  const parts = (blocks.length > 0 ? blocks : [cell])
    .map((block) => String(block.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((part) => part !== '');
  return parts.join(' ');
}

/**
 * Serialize a rendered table element to tab-separated rows. A `colspan` cell
 * is padded with empty fields so the following columns stay aligned.
 */
export function tableElementToTSV(table) {
  const rows = Array.from(table.querySelectorAll('tr')).filter((row) => row.closest('table') === table);
  return rows
    .map((row) => {
      const fields = [];
      for (const cell of Array.from(row.children)) {
        if (cell.tagName !== 'TD' && cell.tagName !== 'TH') continue;
        fields.push(cellText(cell));
        const span = Math.max(1, Number(cell.getAttribute('colspan')) || 1);
        for (let extra = 1; extra < span; extra += 1) fields.push('');
      }
      return fields.join('\t');
    })
    .join('\n');
}

/**
 * Build the clipboard flavours for the current selection, exactly as
 * ProseMirror's copy handler would (same wrapper, same data-pm-slice marker).
 */
export function serializeClipboardPayload(view) {
  const selection = view.state.selection;
  const slice = selection.content();
  const serialized = view.serializeForClipboard(slice);
  let text = serialized.text;
  if (selection instanceof CellSelection) {
    const table = serialized.dom.querySelector('table');
    if (table !== null) text = tableElementToTSV(table);
  }
  return { html: serialized.dom.innerHTML, text };
}

/** Legacy fallback used only when the async Clipboard API is missing/blocked. */
function legacyCopy(html) {
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof document.execCommand !== 'function') {
    return false;
  }
  const holder = document.createElement('div');
  holder.contentEditable = 'true';
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;white-space:pre-wrap;';
  holder.innerHTML = html;
  document.body.appendChild(holder);
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(holder);
  let ok = false;
  try {
    selection.removeAllRanges();
    selection.addRange(range);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    if (selection !== null) selection.removeAllRanges();
    holder.remove();
  }
  return ok === true;
}

/**
 * Put both flavours on the clipboard. The async Clipboard API is the primary
 * path; execCommand('copy') is only a fallback when it is not usable at all
 * (e.g. an insecure context or a missing ClipboardItem).
 */
export async function writeClipboardPayload({ html, text }) {
  const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;
  if (clipboard && typeof clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      });
      await clipboard.write([item]);
      return { ok: true, method: 'navigator.clipboard.write' };
    } catch (error) {
      if (legacyCopy(html)) return { ok: true, method: 'execCommand', error };
      return { ok: false, reason: 'write-failed', error };
    }
  }
  if (legacyCopy(html)) return { ok: true, method: 'execCommand' };
  return { ok: false, reason: 'write-unavailable' };
}

/** Copy plain text with a textarea selection fallback for unfocused/denied cases. */
function legacyCopyText(text) {
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof document.execCommand !== 'function') {
    return false;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-10000px;top:0;opacity:0;pointer-events:none;';
  const active = document.activeElement;
  document.body.appendChild(area);
  let ok = false;
  try {
    area.select();
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (active instanceof HTMLElement) active.focus({ preventScroll: true });
  }
  return ok === true;
}

/**
 * Copy plain text only (used by the code-block button). Prefers the async
 * clipboard API and falls back to a temporary selected textarea when the
 * document is unfocused or the API is denied.
 */
export async function writeTextToClipboard(text) {
  const value = String(text ?? '');
  const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(value);
      return { ok: true, method: 'navigator.clipboard.writeText' };
    } catch (error) {
      if (legacyCopyText(value)) return { ok: true, method: 'execCommand', error };
      return { ok: false, reason: 'write-failed', error };
    }
  }
  if (legacyCopyText(value)) return { ok: true, method: 'execCommand' };
  return { ok: false, reason: 'write-unavailable' };
}

/**
 * Read both flavours. `read()` gives HTML + text in one item; if only
 * `readText()` is usable we still paste plain text. Never throws: the caller
 * turns a failure into a visible "press ⌘V / Ctrl+V" notice.
 */
export async function readClipboardPayload() {
  const clipboard = typeof navigator === 'undefined' ? null : navigator.clipboard;
  if (!clipboard) return { ok: false, reason: 'unavailable' };
  let lastError = null;
  if (typeof clipboard.read === 'function' && typeof ClipboardItem !== 'undefined') {
    try {
      const items = await clipboard.read();
      let html = '';
      let text = '';
      for (const item of items) {
        const types = Array.from(item.types || []);
        if (types.includes('text/html')) {
          const blob = await item.getType('text/html');
          html = await blob.text();
        }
        if (types.includes('text/plain')) {
          const blob = await item.getType('text/plain');
          text = await blob.text();
        }
      }
      if (html !== '' || text !== '') return { ok: true, html, text, method: 'navigator.clipboard.read' };
    } catch (error) {
      lastError = error;
    }
  }
  if (typeof clipboard.readText === 'function') {
    try {
      const text = await clipboard.readText();
      if (text !== '') return { ok: true, html: '', text, method: 'navigator.clipboard.readText' };
      if (lastError === null) return { ok: false, reason: 'empty' };
    } catch (error) {
      lastError = lastError || error;
    }
  }
  return { ok: false, reason: lastError === null ? 'empty' : 'denied', error: lastError };
}

/**
 * Dispatch a synthetic paste with the given ClipboardData. ProseMirror's paste
 * handler reads `event.clipboardData`; a real ClipboardEvent with a DataTransfer
 * is used where the constructor accepts it, otherwise an Event shim carrying the
 * same `clipboardData` property.
 */
export function dispatchPasteEvent(view, { html = '', text = '' }) {
  const data = new DataTransfer();
  if (html !== '') data.setData('text/html', html);
  if (text !== '') data.setData('text/plain', text);
  let event;
  try {
    event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    if (event.clipboardData !== data) throw new Error('clipboardData was not accepted');
  } catch {
    event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
  }
  view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Copy the current selection (prose or cells) to the clipboard. */
export async function copyEditorSelection(editor) {
  if (!editor || editor.isDestroyed) return { ok: false, reason: 'no-editor' };
  if (!hasClipboardSelection(editor.state)) return { ok: false, reason: 'empty-selection' };
  const payload = serializeClipboardPayload(editor.view);
  const written = await writeClipboardPayload(payload);
  return { ...written, ...payload };
}

/**
 * Copy, then clear the selected content. For a CellSelection ProseMirror's
 * deleteSelection empties the cells in place (rows and columns are untouched).
 */
export async function cutEditorSelection(editor) {
  const result = await copyEditorSelection(editor);
  if (!result.ok) return result;
  if (editor.isDestroyed) return result;
  const { selection } = editor.state;
  if (selection.empty) return result;
  editor.view.dispatch(editor.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'));
  return result;
}

/**
 * Paste from the system clipboard through ProseMirror's normal paste pipeline.
 * `plain` skips the HTML flavour and uses EditorView.pasteText (preferPlain).
 */
export async function pasteFromClipboard(editor, { plain = false } = {}) {
  if (!editor || editor.isDestroyed) return { ok: false, reason: 'no-editor' };
  const clip = await readClipboardPayload();
  if (!clip.ok) return clip;
  if (plain) {
    const text = clip.text !== '' ? clip.text : clip.html.replace(/<[^>]+>/g, ' ');
    if (text.trim() === '') return { ok: false, reason: 'empty' };
    editor.view.pasteText(text);
    return { ok: true, method: clip.method };
  }
  const handled = dispatchPasteEvent(editor.view, clip);
  return { ok: true, handled, method: clip.method };
}
