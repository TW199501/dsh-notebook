/**
 * Content invariants for the detailed zh-TW setup guide. The field names are
 * the labels actually rendered in Settings; each field id is also the anchor
 * used by the ? button beside that field.
 */
import assert from 'node:assert/strict';

import { SETTINGS_GUIDES_ZH_TW, findGuideSection } from '../src/settings-guides.js';

const requiredFields = {
  local: ['筆記本資料夾', '建立 dsh-notebook 子資料夾', '搜尋'],
  github: ['擁有者', '倉庫', '分支', '路徑前綴', 'Personal access token', '允許公開倉庫', '啟用此同步'],
  google: ['OAuth 用戶端 ID', 'OAuth 用戶端密鑰', 'Refresh token', '資料夾 ID（選填）', '啟用此同步'],
  webdav: ['伺服器 URL', '使用者名稱', 'WebDAV 密碼', '遠端路徑', '啟用此同步'],
  s3: ['Endpoint', 'Region', 'Bucket', '前綴', 'Access key ID', 'Secret access key', '啟用此同步'],
};

const allIds = new Set();
let coveredFields = 0;
for (const [section, expected] of Object.entries(requiredFields)) {
  const guide = SETTINGS_GUIDES_ZH_TW[section];
  assert.ok(guide, `missing guide section ${section}`);
  assert.ok(typeof guide.fit === 'string' && guide.fit.length > 10, `${section}: missing fit`);
  assert.ok(guide.prepare.length >= 2, `${section}: needs at least two preparation items`);
  assert.ok(guide.steps.length >= 4, `${section}: needs detailed steps`);
  assert.ok(guide.errors.length >= 3, `${section}: needs common errors`);
  assert.deepEqual(guide.fields.map((field) => field.name), expected, `${section}: field labels must match the UI`);
  for (const field of guide.fields) {
    assert.ok(typeof field.id === 'string' && field.id !== '', `${section}: field has no id`);
    assert.ok(!allIds.has(field.id), `duplicate field anchor ${field.id}`);
    allIds.add(field.id);
    assert.equal(findGuideSection(field.id), section, `${field.id} is not mapped back to ${section}`);
    assert.ok(typeof field.example === 'string' && field.example !== '', `${field.id}: missing example`);
    assert.ok(typeof field.note === 'string' && field.note.length > 5, `${field.id}: missing note`);
    coveredFields += 1;
  }
  for (const step of guide.steps) {
    assert.ok(typeof step.title === 'string' && step.title !== '', `${section}: step has no title`);
    assert.ok(typeof step.text === 'string' && step.text.length > 10, `${section}: step ${step.title} is too short`);
  }
  for (const error of guide.errors) {
    assert.ok(error.symptom && error.cause && error.fix, `${section}: incomplete error entry`);
  }
  assert.ok(findGuideSection(section) === section, `${section}: top-level anchor broken`);
}

// Specific examples required by the request must actually be present.
const text = JSON.stringify(SETTINGS_GUIDES_ZH_TW);
for (const needle of [
  '~/Documents/Notes',
  'D:\\\\Notes',
  'dsh-learning-tutor',
  'Fine-grained tokens',
  'Contents: Read and write',
  '允許公開倉庫',
  'Google Drive API',
  'OAuth 同意畫面',
  'Authorized redirect URIs',
  'https://developers.google.com/oauthplayground',
  'drive.file',
  'Publish app',
  '七天',
  'https://cloud.example.com/remote.php/dav/files/使用者名稱/Notes/',
  'https://nas.example.com:5006/Notes/',
  'https://dav.jianguoyun.com/dav/',
  'https://s3.ap-northeast-1.amazonaws.com',
  'r2.cloudflarestorage.com',
  'MinIO',
  'ListBucket',
  'GetObject',
  'PutObject',
  'DeleteObject',
]) {
  assert.ok(text.includes(needle), `guide is missing required example: ${needle}`);
}
assert.ok(text.includes('`auto`') || text.includes('auto（R2）') || text.includes('填 `auto`'), 'R2 auto region example missing');

console.log(`check-guides: ok (${Object.keys(requiredFields).length} guides, ${coveredFields} field examples, anchors verified)`);
