/**
 * Regression check for the notebook paste heuristic: pasted source code
 * (YAML/JSON/JS/…) must be recognised as code and wrapped in a fenced block,
 * while prose Markdown keeps the normal Markdown path.
 *
 * These two functions MUST stay in sync with the identically named helpers in
 * `src/notebook.js` (see `handlePaste` in `NoteEditor`).
 */
import assert from 'node:assert';

function looksLikeCode(text) {
  if (typeof text !== 'string' || text.trim() === '') return false;
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length < 2) return false;
  let code = 0;
  let prose = 0;
  let sawBlockScalar = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^[-\w."'<>/]+\s*:\s*\|$/.test(line)) { sawBlockScalar = true; code += 4; }
    else if (/^[-\w."'<>/]+\s*:\s*$/.test(line)) code += 2;
    else if (/^[-\w."'<>/]+\s*:\s+/.test(line)) code += 2;
    if (/^[{}[\]]/.test(line)) code += 1;
    if (/[;{}]$/.test(line)) code += 1;
    if (/\$\{\{/.test(line) || /^\s*-\s+uses?\s*:/.test(line)) code += 3;
    if (/^(import|export|from|const|let|var|function|def|class|return|if|for|while|switch|case|public|private|static|package|require|use)\b/.test(line)) code += 2;
    if (/^#{1,6}\s+\w/.test(line)) prose += 2;
    if (/^\d{1,9}[.)]\s+/.test(line)) prose += 1;
  }
  if (sawBlockScalar) code += 6;
  return code > prose;
}

function guessCodeLanguage(text) {
  const first = text.split('\n').find((line) => line.trim() !== '') || '';
  if (/^---\s*$/.test(first) || /^[-\w."'<>/]+\s*:\s/.test(first)) return 'yaml';
  if (first.startsWith('{') || first.startsWith('[')) return 'json';
  if (/^\s*(import|export|from)\b/.test(first)) return 'ts';
  if (/^\s*(const|let|var|function|class)\b/.test(first) || /=>/.test(first)) return 'js';
  if (/^\s*(def|class)\b/.test(first) || /^import\s+\w+\s*$/.test(first)) return 'python';
  return '';
}

// A GitHub-Actions-style YAML with `#` comments, `key:` lines, `- uses:` steps,
// `${{ }}` expressions and a `key: |` block scalar — the classic "pasted a
// workflow and it rendered as headings/lists" regression.
const yaml = `name: Claude Code Review
on:
  pull_request:
    types: [opened, synchronize, reopened]
# Added: one review per PR at a time
concurrency:
  group: claude-review-\${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 1
      - uses: anthropics/claude-code-action@v1
        with:
          claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
          prompt: |
            REPO: example/repo
            PR NUMBER: 1
            Review this pull request and reply in Traditional Chinese.`;

const prose = `# 標題

這是一段純散文說明，用來確認多行文字不會被誤判成程式碼。

- 項目一
- 項目二

1. 第一點
2. 第二點`;

const js = `const fs = require('node:fs');

function hello(name) {
  return \`hi \${name}\`;
}

export { hello };`;

assert.equal(looksLikeCode(yaml), true, 'YAML workflow is recognised as code');
assert.equal(guessCodeLanguage(yaml), 'yaml', 'YAML workflow guesses the yaml language');
assert.equal(looksLikeCode(prose), false, 'prose Markdown stays on the Markdown path');
assert.equal(looksLikeCode(js), true, 'JS source is recognised as code');
assert.equal(guessCodeLanguage(js), 'js', 'JS source guesses the js language');

console.log('check-paste: ok (code vs prose paste classification)');
