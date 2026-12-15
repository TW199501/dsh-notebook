/**
 * AI helpers: prompt builders, Markdown clean-up and folder-organisation plan
 * validation. The actual model call lives in NotebookHost so the lesson of
 * "use the model selected in the chat composer" stays a single lookup
 * (`agentDefaultModel.currentSelection()`).
 *
 * The learning-tutor folder is read-only for AI: prompts tell the model to
 * leave it alone and `validateOrganizePlan` strips any action that would touch
 * it, even when the model ignores the instructions.
 */
import { NotebookError } from './errors.js';
import { assertFolderPath, assertNotePath, normalizeRelative, sanitizeTitle } from './paths.js';

/** Folders owned by dsh-learning-tutor; AI must never modify them. */
export const PROTECTED_FOLDERS = ['學習問答'];

/**
 * Whether a relative path points at a protected folder or anything inside it.
 * Malformed paths are treated as not protected (the normal path guard rejects
 * them separately).
 */
export function isProtectedPath(relative) {
  if (typeof relative !== 'string') return false;
  let normalized;
  try {
    normalized = normalizeRelative(relative);
  } catch {
    return false;
  }
  if (normalized === '') return false;
  return PROTECTED_FOLDERS.some((folder) => normalized === folder || normalized.startsWith(folder + '/'));
}

/** The supported note-optimisation actions and their instructions. */
export const OPTIMIZE_ACTIONS = {
  proofread: {
    label: 'Proofread',
    instruction:
      '校對錯字、別字、標點與明顯語病，修正用詞與文法；不要改變段落結構、標題順序或內容重點。',
  },
  structure: {
    label: 'Restructure headings',
    instruction:
      '重排標題結構與段落順序，使層級清楚（只用 ## / ###，不跳級）、重點分明；保留所有資訊，不要刪除重要內容。',
  },
  format: {
    label: 'Fix formatting',
    instruction:
      '修正 Markdown 格式（標題階層、清單符號、表格對齊、程式碼區塊語言標記、空行），不要改寫文字內容。',
  },
  summary: {
    label: 'Summarize',
    instruction:
      '精簡內容並整理重點摘要，刪除重複與冗詞；不要加入新事實，保留關鍵細節與結論。',
  },
};

const OPTIMIZE_SYSTEM = [
  '你是筆記編輯助手。請依指定任務改寫使用者提供的 Markdown 筆記。',
  '規則：',
  '- 只輸出改寫後的完整 Markdown 筆記；不要加入任何說明、前言、後記，也不要用程式碼圍欄包住整篇。',
  '- 保留原意與所有重要事實，不要憑空新增事實。',
  '- 使用與原筆記相同的語言。',
  '- 保持原有的 Markdown 結構與語法；不要新增 HTML 標籤（若原文已有 HTML 標籤，可保留）。',
].join('\n');

/**
 * Build the one-shot messages for optimising a note.
 * @param {string} action one of {@link OPTIMIZE_ACTIONS}
 * @param {string} title note title
 * @param {string} content note Markdown
 */
export function buildOptimizeMessages(action, title, content) {
  const spec = Object.prototype.hasOwnProperty.call(OPTIMIZE_ACTIONS, action) ? OPTIMIZE_ACTIONS[action] : null;
  if (spec === null) throw new NotebookError('notebook/invalid-request', 'Unknown AI action');
  return {
    system: OPTIMIZE_SYSTEM,
    user: `任務：${spec.instruction}\n\n筆記標題：${title}\n\n以下是筆記的完整 Markdown 內容（請直接輸出改寫後的內容，不要輸出任何邊界標記或分隔線）：\n${content}`,
  };
}

/** Strip a wrapping markdown fence and normalise line endings in model output. */
export function normalizeOptimizedMarkdown(text, original) {
  let out = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  const fence = /^```(?:markdown|md)\s*\n([\s\S]*)\n```\s*$/i.exec(out);
  if (fence !== null) out = fence[1].trim();
  // Some models still wrap the whole answer in horizontal-rule delimiters
  // (mirroring the old prompt style). Drop exactly one such wrapper pair
  // unless the original note itself uses rules at its edges.
  const lines = out.split('\n');
  if (
    lines.length >= 3 &&
    /^-{3,}\s*$/.test(lines[0].trim()) &&
    /^-{3,}\s*$/.test(lines[lines.length - 1].trim())
  ) {
    const originalLines = String(original ?? '').replace(/\r\n/g, '\n').trim().split('\n');
    const originalHasEdgeRule =
      originalLines.length > 0 &&
      (/^-{3,}\s*$/.test(originalLines[0].trim()) || /^-{3,}\s*$/.test(originalLines[originalLines.length - 1].trim()));
    if (!originalHasEdgeRule) {
      const inner = lines.slice(1, -1).join('\n').trim();
      if (inner !== '') out = inner;
    }
  }
  return out;
}

/** Parse a JSON object from a model response, tolerating a single code fence. */
export function parseJsonLoose(text) {
  let raw = String(text ?? '').trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i.exec(raw);
  if (fence !== null) raw = fence[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('No JSON object found');
  return JSON.parse(raw.slice(start, end + 1));
}

const ORGANIZE_SYSTEM = [
  '你是筆記整理助手。請根據資料夾與筆記內容，提出如何整理左邊資料夾樹的方案。',
  '規則：',
  '- 只能提出三種動作：create-folder（建立資料夾）、move-note（移動筆記，可同時改名）、rename-note（重新命名筆記）。',
  '- 不可刪除任何東西；不可更動受保護資料夾「學習問答」及其底下的任何檔案，也不要建立或移動到它裡面。',
  '- 使用繁體中文（若筆記主要是其他語言，可用該語言）。',
  '- 只輸出單一 JSON 物件，不要任何其他文字，也不要程式碼圍欄。',
  'JSON 格式：',
  '{"summary":"一兩句說明","actions":[',
  '  {"type":"create-folder","path":"新資料夾/子資料夾"},',
  '  {"type":"move-note","from":"舊資料夾/筆記.md","to":"新資料夾/筆記.md"},',
  '  {"type":"rename-note","from":"舊資料夾/筆記.md","to":"新標題"}',
  ']}',
  '- move-note 的 to 是完整新路徑（結尾 .md）；rename-note 的 to 是新標題（不含 .md）。',
  '- 只使用現有的資料夾路徑，或同一方案中建立的資料夾。',
  '- 如果目前結構已合適，actions 可以是空陣列。',
].join('\n');

/**
 * Build the one-shot messages for proposing a folder-organisation plan.
 * @param {{ folders: Array<{path: string}>, notes: Array<{path: string, title?: string, content?: string, protected?: boolean}> }} input
 */
export function buildOrganizeMessages(input) {
  const folders = Array.isArray(input.folders) ? input.folders : [];
  const notes = Array.isArray(input.notes) ? input.notes : [];
  const lines = ['現有資料夾：'];
  if (folders.length === 0) lines.push('- （根目錄）');
  for (const folder of folders) {
    lines.push(`- ${folder.path}${isProtectedPath(folder.path) ? '（受保護，勿動）' : ''}`);
  }
  lines.push('', '現有筆記：');
  let budget = 36000;
  for (const note of notes) {
    lines.push('---', `路徑：${note.path}`);
    if (note.title) lines.push(`標題：${note.title}`);
    if (note.protected === true || isProtectedPath(note.path)) {
      lines.push('（受保護，勿動）');
      continue;
    }
    if (budget <= 0) continue;
    const excerpt = String(note.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (excerpt !== '') {
      lines.push(`內容摘要：${excerpt}`);
      budget -= excerpt.length;
    }
  }
  return { system: ORGANIZE_SYSTEM, user: lines.join('\n') };
}

/**
 * Validate and sanitise an AI folder-organisation plan against the live tree.
 * Invalid, unsafe or protected actions are dropped and reported in `skipped`.
 * Returned rename-note actions carry the full destination path in `to`.
 * @param {unknown} plan parsed model JSON
 * @param {{ folders: Array<{path: string}>, notes: Array<{path: string}> }} tree
 */
export function validateOrganizePlan(plan, tree) {
  const rawActions = plan !== null && typeof plan === 'object' && Array.isArray(plan.actions) ? plan.actions : [];
  const summary = plan !== null && typeof plan === 'object' && typeof plan.summary === 'string' ? plan.summary.trim().slice(0, 2000) : '';
  const existingFolders = new Set((tree.folders || []).map((folder) => folder.path));
  const existingNotes = new Set((tree.notes || []).map((note) => note.path));
  const plannedFolders = new Set();
  const actions = [];
  const skipped = [];
  const skip = (action, reason) => skipped.push({ action, reason });

  /** Add a folder and any missing ancestors, in parent-first order. */
  const addFolder = (folderPath) => {
    if (existingFolders.has(folderPath) || plannedFolders.has(folderPath)) return;
    const segments = folderPath.split('/');
    let current = '';
    for (const segment of segments) {
      current = current === '' ? segment : `${current}/${segment}`;
      if (isProtectedPath(current)) return;
      if (existingFolders.has(current) || plannedFolders.has(current)) continue;
      plannedFolders.add(current);
      actions.push({ type: 'create-folder', path: current });
    }
  };

  for (const raw of rawActions) {
    if (raw === null || typeof raw !== 'object' || raw.type !== 'create-folder') continue;
    const label = { type: 'create-folder', path: raw.path };
    try {
      const folderPath = assertFolderPath(raw.path);
      if (isProtectedPath(folderPath)) {
        skip(label, 'protected');
        continue;
      }
      if (existingFolders.has(folderPath)) {
        skip(label, 'exists');
        continue;
      }
      addFolder(folderPath);
    } catch (error) {
      skip(label, error instanceof Error ? error.message : String(error));
    }
  }

  const touched = new Set();
  for (const raw of rawActions) {
    if (raw === null || typeof raw !== 'object') continue;
    if (raw.type !== 'move-note' && raw.type !== 'rename-note') continue;
    const label = { type: raw.type, from: raw.from, to: raw.to };
    try {
      const from = assertNotePath(raw.from);
      if (isProtectedPath(from)) {
        skip(label, 'protected');
        continue;
      }
      if (!existingNotes.has(from)) {
        skip(label, 'missing');
        continue;
      }
      if (touched.has(from)) {
        skip(label, 'duplicate');
        continue;
      }
      if (raw.type === 'move-note') {
        const to = assertNotePath(raw.to);
        if (isProtectedPath(to)) {
          skip(label, 'protected');
          continue;
        }
        const folder = to.includes('/') ? to.slice(0, to.lastIndexOf('/')) : '';
        if (folder !== '' && !existingFolders.has(folder) && !plannedFolders.has(folder)) {
          skip(label, 'missing-folder');
          continue;
        }
        if (to !== from && existingNotes.has(to)) {
          skip(label, 'target-exists');
          continue;
        }
        touched.add(from);
        actions.push({ type: 'move-note', from, to });
      } else {
        const folder = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
        const rawTo = String(raw.to ?? '').replace(/\.md$/i, '');
        const base = rawTo.includes('/') ? rawTo.slice(rawTo.lastIndexOf('/') + 1) : rawTo;
        const title = sanitizeTitle(base, '');
        if (title === '') {
          skip(label, 'invalid-title');
          continue;
        }
        const to = folder === '' ? `${title}.md` : `${folder}/${title}.md`;
        if (isProtectedPath(to)) {
          skip(label, 'protected');
          continue;
        }
        if (to !== from && existingNotes.has(to)) {
          skip(label, 'target-exists');
          continue;
        }
        touched.add(from);
        actions.push({ type: 'rename-note', from, to });
      }
    } catch (error) {
      skip(label, error instanceof Error ? error.message : String(error));
    }
  }

  return { summary, actions, skipped };
}
