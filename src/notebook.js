/**
 * Browser half of the notebook bundle: one left-sidebar entry that opens a
 * root-scoped main-area page holding a folder tree beside a Markdown editor.
 *
 * Notes and folders are plugin-owned data kept in this app's local browser
 * storage (`dsh.notebook.v1`), so they survive panel switches, page reloads and
 * DSH restarts, and they never enter the session log. The editor is TipTap: a
 * ProseMirror-backed WYSIWYG surface with our own toolbar, plus a Markdown
 * source mode. Notes are stored as Markdown; React and react-dom resolve from
 * the page's module table, so the bundle only carries the editor itself.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import { createEditorExtensions } from './editor-extensions.js';
import { SETTINGS_GUIDES_ZH_TW, findGuideSection } from './settings-guides.js';
import { CellSelection } from '@tiptap/pm/tables';
import { TextSelection } from '@tiptap/pm/state';
import { mermaidMarkdownForPastedText, tryPasteMermaidIntoCodeBlock } from './mermaid-detect.js';
import {
  clipboardShortcut,
  clipboardMenuDisabled,
  isApplePlatform,
  copyEditorSelection,
  cutEditorSelection,
  pasteFromClipboard,
} from './clipboard.js';

const h = React.createElement;

function createPlugin() {
    const NS = 'notebook';
    const PANEL_ID = 'notebook';
    const STORAGE_KEY = 'dsh.notebook.v1';
    const SAVE_DELAY = 400;
    const DEFAULT_NOTES_SETTINGS = {
      defaultMode: 'wysiwyg',
      fontSize: 15,
      lineWidth: 780,
      lineWidthMode: 'auto',
      autosaveMs: 800,
      sort: 'updated-desc',
      template: '',
      aiModel: null,
    };
    const NOTE_SORTS = ['updated-desc', 'updated-asc', 'title-asc', 'title-desc'];
    const AUTO_LINE_WIDTH_MAX = 1040;
    const LEGACY_LINE_WIDTH_DEFAULTS = [720, 780];
    /** Folders owned by dsh-learning-tutor; AI helpers must not modify them. */
    const PROTECTED_FOLDERS = ['學習問答'];

    function isProtectedPath(relative) {
      const normalized = String(relative || '').replace(/^\/+|\/+$/g, '');
      if (normalized === '') return false;
      return PROTECTED_FOLDERS.some((folder) => normalized === folder || normalized.startsWith(folder + '/'));
    }

    /** Keep only a well-formed AI selection; null means "follow the chat model". */
    function normalizeNoteAiModel(value) {
      if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
      const provider = typeof value.provider === 'string' ? value.provider.trim() : '';
      const model = typeof value.model === 'string' ? value.model.trim() : '';
      if (provider === '' || model === '') return null;
      const normalized = { provider: provider.slice(0, 200), model: model.slice(0, 300) };
      if (typeof value.reasoningEffort === 'string' && value.reasoningEffort.trim() !== '') {
        normalized.reasoningEffort = value.reasoningEffort.trim().slice(0, 100);
      }
      return normalized;
    }

    /** Keep the client's note defaults aligned with the Host's settings validation. */
    function normalizeNotesSettings(value) {
      const defaults = DEFAULT_NOTES_SETTINGS;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ...defaults };
      const clamp = (input, fallback, min, max) => {
        const number = Number(input);
        return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
      };
      const lineWidth = clamp(value.lineWidth, defaults.lineWidth, 480, 1200);
      const lineWidthMode =
        value.lineWidthMode === 'auto' || value.lineWidthMode === 'custom'
          ? value.lineWidthMode
          : LEGACY_LINE_WIDTH_DEFAULTS.includes(lineWidth)
            ? 'auto'
            : 'custom';
      return {
        defaultMode: value.defaultMode === 'markdown' ? 'markdown' : 'wysiwyg',
        fontSize: clamp(value.fontSize, defaults.fontSize, 12, 24),
        lineWidth,
        lineWidthMode,
        autosaveMs: clamp(value.autosaveMs, defaults.autosaveMs, 300, 5000),
        sort: NOTE_SORTS.includes(value.sort) ? value.sort : defaults.sort,
        template: typeof value.template === 'string' ? value.template.slice(0, 20000) : '',
        aiModel: normalizeNoteAiModel(value.aiModel),
      };
    }

    /** The date stamp substituted for {{date}} when a template is rendered. */
    function noteTemplateDate(now) {
      const date = now || new Date();
      const pad = (value) => String(value).padStart(2, '0');
      return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /** Expand {{title}} and {{date}} inside the user's new-note template. */
    function renderNoteTemplate(template, title, dateText) {
      if (typeof template !== 'string' || template === '') return '';
      const stamp = typeof dateText === 'string' ? dateText : noteTemplateDate(new Date());
      return template
        .replace(/\{\{\s*title\s*\}\}/g, title || '')
        .replace(/\{\{\s*date\s*\}\}/g, stamp);
    }

    const en = {
      panel: 'Notebook',
      title: 'Notebook',
      subtitle: 'Organize Markdown notes in folders.',
      newNote: 'New note',
      newFolder: 'New folder',
      searchPlaceholder: 'Search notes',
      clearSearch: 'Clear search',
      notebookRoot: 'Notebook',
      untitledNote: 'Untitled note',
      untitledFolder: 'New folder',
      noteCount: 'Notes: {count}',
      folderCount: 'Folders: {count}',
      emptyTitle: 'Start your first note',
      emptyHint: 'Notes are saved as Markdown. Create folders in the tree to keep related notes together.',
      markdownHint: 'Markdown works here: # headings, **bold**, - lists, `code` and tables.',
      folderEmptyHint: 'This folder has no notes yet.',
      recentNotes: 'Recently updated',
      titlePlaceholder: 'Note title',
      editorPlaceholder: 'Start writing…',
      saving: 'Saving…',
      savedAt: 'Saved {time}',
      saveFailed: 'Could not save. Try again.',
      loadFailed: 'Could not load this note.',
      loadingNotebook: 'Loading notebook…',
      loadingNote: 'Loading note…',
      storageUnavailable: 'File storage is unavailable',
      storageUnavailableHint: 'The notebook could not reach its folder. Retry, or check the storage settings.',
      retry: 'Retry',
      conflictTitle: 'This note changed on disk.',
      conflictKeepLocal: 'Keep mine',
      conflictUseDisk: 'Use disk version',
      settingsSwitchProvider: 'Enabling this turns off {from}.',
      settingsOpen: 'Storage settings',
      settingsTitle: 'Storage settings',
      settingsClose: 'Close',
      settingsSubtitle: 'Choose where notes are stored and how they sync.',
      settingsTabLocal: 'Local',
      settingsTabGoogle: 'Google Drive',
      settingsTabGithub: 'GitHub',
      settingsTabWebdav: 'WebDAV',
      settingsTabS3: 'S3',
      settingsTabHelp: 'Setup guide',
      settingsTabNotes: 'Notes',
      settingsNotesHeading: 'Note defaults',
      settingsDefaultMode: 'Default view',
      settingsModeWysiwyg: 'WYSIWYG editor',
      settingsModeMarkdown: 'Markdown source',
      settingsFontSize: 'Editor font size (px)',
      settingsLineWidth: 'Editor line width (px)',
      settingsLineWidthAuto: 'Auto (auto)',
      settingsLineWidthCustom: 'Custom px',
      settingsLineWidthHint: 'Auto follows the editor pane and caps long lines at a comfortable 1040px. Custom lets you set 480–1200px.',
      settingsAutosaveMs: 'Autosave delay (ms)',
      settingsSort: 'Note order',
      settingsSortUpdatedDesc: 'Updated (newest first)',
      settingsSortUpdatedAsc: 'Updated (oldest first)',
      settingsSortTitleAsc: 'Title (A-Z)',
      settingsSortTitleDesc: 'Title (Z-A)',
      settingsTemplate: 'New note template',
      settingsTemplateHint: 'Used when creating a note. Supports {{title}} and {{date}}.',
      settingsAiModel: 'AI model',
      settingsAiModelHint: 'Model used for AI optimize and organize. Only currently signed-in or configured AI models are listed; by default it follows the model selected in the chat composer.',
      settingsAiFollow: 'Follow chat model',
      settingsAiFollowCurrent: 'Current: {model}',
      settingsAiUnavailablePinned: 'The selected model is no longer available; AI will use the chat composer model instead.',
      settingsAiLoading: 'Loading available models…',
      settingsAiEmpty: 'No AI models are available.',
      settingsAiLoadError: 'Could not load the AI model list.',
      settingsAiSearchPlaceholder: 'Search models…',
      settingsAiSearchClear: 'Clear search',
      settingsAiSearchEmpty: 'No matching models.',
      settingsAiRetry: 'Retry',
      settingsAiReload: 'Refresh model list',
      settingsAiProviderAccount: 'DeepSeek Account',
      settingsAiGroupFailure: 'Could not load {name}: {message}',
      settingsAboutHeading: 'About',
      settingsAboutNotebook: 'Notebook version',
      settingsAboutTiptap: 'TipTap version',
      settingsAboutUpdate: 'TipTap update',
      settingsAboutNotChecked: 'Not checked',
      settingsAboutUpToDate: 'Up to date',
      settingsAboutUpdateAvailable: 'Update available: {version}',
      settingsAboutUpdateHint: 'TipTap is bundled into the plugin. The button below triggers the GitHub Actions update workflow: it updates TipTap, rebuilds, runs checks, and opens a PR to dev. It does not release directly.',
      settingsCheckUpdate: 'Check TipTap update',
      settingsCheckingUpdate: 'Checking...',
      settingsUpdateCheckFailed: 'Check failed: {error}',
      settingsStartUpdate: 'Update and release now',
      settingsStartingUpdate: 'Starting workflow…',
      settingsUpdateConfirmTitle: 'Trigger the TipTap update workflow?',
      settingsUpdateConfirmVersions: 'Current version {current} → target version {target}',
      settingsUpdateConfirmBody: 'This runs the GitHub Actions update-editor workflow on dev: it updates TipTap, rebuilds the client bundle, runs the checks, pushes the chore/update-tiptap-{target} branch, and opens a PR to dev. It does not release directly; the update takes effect only after the PR is merged and released.',
      settingsUpdateConfirmAction: 'Trigger workflow',
      settingsUpdateQueued: 'Triggered — waiting for a GitHub Actions runner…',
      settingsUpdateDispatched: 'Triggered — open the GitHub Actions page to follow progress.',
      settingsUpdateInProgress: 'Running — GitHub Actions is updating, rebuilding and opening the PR…',
      settingsUpdateSucceeded: 'Succeeded — the update workflow finished. Review and merge the PR it opened.',
      settingsUpdateFailed: 'The update workflow failed or was cancelled. Open the run for details; you can try again afterwards.',
      settingsUpdateManual: 'Could not start it automatically ({reason}). The GitHub Actions page was opened; press “Run workflow” there.',
      settingsUpdateOpenRun: 'Open this workflow run',
      settingsUpdateOpenActions: 'Open the GitHub Actions page',
      settingsUpdateStatusError: 'Could not refresh the workflow status: {error}',
      settingsUpdateStartError: 'Could not start the update workflow: {error}',
      settingsPathLabel: 'Notebook folder',
      settingsBrowse: 'Browse…',
      settingsSubfolder: 'Create a dsh-notebook subfolder',
      settingsValidate: 'Check folder',
      settingsValidating: 'Checking…',
      settingsValidationOk: 'Folder is usable.',
      settingsValidationMissing: 'Folder does not exist yet; it will be created on save.',
      settingsValidationError: 'Folder is not usable.',
      settingsSearchLabel: 'Search',
      settingsSearchAuto: 'Auto',
      settingsSearchRipgrep: 'ripgrep',
      settingsSearchOff: 'Off',
      settingsSearchFts: 'SQLite FTS index',
      settingsSearchHint: 'Auto uses ripgrep below 2,000 notes and the SQLite FTS index above it.',
      settingsIndexUnknown: 'Index status is unavailable.',
      settingsIndexStatus: '{notes} notes, mode {mode}, built {time}',
      settingsIndexBuilding: 'Building…',
      settingsRebuildIndex: 'Rebuild index',
      settingsSyncStatus: '{provider}: {pending} pending, last sync {time}',
      settingsSyncNever: 'never',
      settingsSyncStatusUnknown: 'Sync status is unavailable.',
      settingsSyncNow: 'Sync now',
      settingsSyncRunning: 'Syncing…',
      settingsSyncSucceeded: 'Synced: pulled {pulled}, pushed {pushed}, conflicts {conflicts}.',
      settingsSyncFailed: 'Sync failed:',
      settingsEnableSync: 'Enable this sync',
      settingsProviderEnabled: 'Active',
      settingsTestConnection: 'Test connection',
      settingsTesting: 'Testing…',
      settingsTestSavedHint: 'Testing uses the saved settings; save first if you changed fields.',
      settingsSecretSet: 'Configured',
      settingsSecretKeep: 'Configured; leave blank to keep',
      settingsOwner: 'Owner',
      settingsRepo: 'Repository',
      settingsBranch: 'Branch',
      settingsPathPrefix: 'Path prefix',
      settingsToken: 'Personal access token',
      settingsAllowPublic: 'Allow a public repository',
      settingsClientId: 'OAuth client ID',
      settingsClientSecret: 'OAuth client secret',
      settingsRefreshToken: 'Refresh token',
      settingsFolderId: 'Folder ID (optional)',
      settingsMode: 'Authorization',
      settingsModeOauth: 'OAuth user consent',
      settingsModeService: 'Service account (not available yet)',
      settingsBaseUrl: 'Server URL',
      settingsUsername: 'Username',
      settingsWebdavSecret: 'WebDAV credential',
      settingsRemotePath: 'Remote path',
      settingsEndpoint: 'Endpoint',
      settingsRegion: 'Region',
      settingsBucket: 'Bucket',
      settingsPrefix: 'Prefix',
      settingsAccessKey: 'Access key ID',
      settingsSecretKey: 'Secret access key',
      settingsProviderDisabled: 'Not configured',
      settingsHelpIntro: 'The ? next to each field jumps to the matching section below. Expand a storage method to read its full steps.',
      settingsGuideFit: 'Who this is for',
      settingsGuidePrepare: 'Before you start',
      settingsGuideSteps: 'Step-by-step setup',
      settingsGuideFields: 'Field examples',
      settingsGuideField: 'Field',
      settingsGuideExample: 'Example',
      settingsGuideNote: 'Notes',
      settingsGuideErrors: 'Common problems',
      settingsGuideCause: 'Cause',
      settingsGuideFix: 'Fix',
      settingsGuideFieldHelp: 'Read the guide for {field}',
      settingsHelpLocal: 'Local folder\n- Pick any absolute folder (or type ~/...).\n- The folder is created on save when it does not exist.\n- dsh-learning-tutor can point at the same folder.',
      settingsHelpGoogle: 'Google Drive\n- Create an OAuth client in Google Cloud Console.\n- Enable the Drive API and use the drive.file scope.\n- OAuth refresh tokens in testing mode may expire after 7 days.',
      settingsHelpGithub: 'GitHub\n- Create a personal access token with the repo scope.\n- Private repositories only unless you explicitly allow public ones.\n- The token is written to secrets, never to settings.json.',
      settingsHelpWebdav: 'WebDAV\n- Enter the collection URL, for example https://cloud.example.com/remote.php/dav/files/user.\n- Use an app password when your provider supports one.\n- The notebook path is created below that URL.',
      settingsHelpS3: 'S3-compatible storage\n- Works with AWS S3, Cloudflare R2 and MinIO.\n- Use an access key limited to the bucket and prefix.\n- The prefix is created on the first sync.',
      settingsViewFull: 'Open the full guide',
      settingsSave: 'Save and apply',
      settingsSaving: 'Saving…',
      settingsSaved: 'No unsaved changes',
      settingsDirty: 'Unsaved changes',
      settingsSaveFailed: 'Could not save the settings.',
      settingsLoadFailed: 'Could not load the settings.',
      settingsDiscardTitle: 'Discard unsaved changes?',
      settingsDiscardBody: 'Your changes to the storage settings will be lost.',
      settingsDiscardConfirm: 'Discard',
      settingsPickerUnavailable: 'No folder picker is available here; type the path directly.',
      settingsCurrentRoot: 'Current folder: {dir}',
      helpDirTitle: 'Folder path',
      helpDirText: 'Absolute path (or ~/...) to the folder that holds the notes. It is created on save if missing.',
      helpSubfolderTitle: 'Subfolder',
      helpSubfolderText: 'When enabled, notes live in <chosen folder>/dsh-notebook so other files in the parent stay separate.',
      helpSearchTitle: 'Search mode',
      helpSearchText: 'Auto uses the SQLite FTS index above 2,000 notes and ripgrep below it. Rebuild the index from the Local tab after large imports.',
      characters: '{count} characters',
      lines: '{count} lines',
      updatedAt: 'Updated {time}',
      viewEdit: 'Edit',
      viewSplit: 'Split',
      viewPreview: 'Preview',
      toolBold: 'Bold',
      toolItalic: 'Italic',
      toolStrike: 'Strikethrough',
      toolH1: 'Heading 1',
      toolH2: 'Heading 2',
      toolH3: 'Heading 3',
      toolParagraph: 'Body text',
      toolUnderline: 'Underline',
      toolFullscreen: 'Fullscreen',
      toolExitFullscreen: 'Exit fullscreen',
      viewSource: 'Markdown source',
      sourceHint: 'Edit Markdown directly; apply to render it again.',
      applySource: 'Apply',
      linkDialogTitle: 'Insert link',
      imageDialogTitle: 'Insert image',
      urlLabel: 'URL',
      linkTextLabel: 'Link text',
      altLabel: 'Alt text',
      optional: 'Optional',
      insert: 'Insert',
      fullscreenFailed: 'Fullscreen is unavailable here.',
      toolQuote: 'Quote',
      toolUl: 'Bulleted list',
      toolOl: 'Numbered list',
      toolTask: 'Task list',
      toolCode: 'Inline code',
      toolCodeBlock: 'Code block',
      toolLink: 'Link',
      toolImage: 'Image',
      toolTable: 'Table',
      toolHr: 'Divider',
      toolMore: 'More',
      toolH4: 'Heading 4',
      toolH5: 'Heading 5',
      toolH6: 'Heading 6',
      toolAlignLeft: 'Align left',
      toolAlignCenter: 'Align center',
      toolAlignRight: 'Align right',
      toolAlignJustify: 'Justify',
      toolHighlight: 'Highlight',
      toolTextColor: 'Text color',
      toolColorClear: 'Default color',
      toolSuperscript: 'Superscript',
      toolSubscript: 'Subscript',
      toolClearFormatting: 'Clear formatting',
      tableMenuLabel: 'Table actions',
      tableAddRowBefore: 'Add row above',
      tableAddRowAfter: 'Add row below',
      tableAddColumnBefore: 'Add column left',
      tableAddColumnAfter: 'Add column right',
      tableDeleteRow: 'Delete row',
      tableDeleteColumn: 'Delete column',
      tableDeleteTable: 'Delete table',
      tableMergeCells: 'Merge cells',
      tableSplitCell: 'Split cell',
      tableToggleHeaderRow: 'Toggle header row',
      clipboardCut: 'Cut',
      clipboardCopy: 'Copy',
      clipboardPaste: 'Paste',
      clipboardPastePlain: 'Paste as plain text',
      clipboardCopied: 'Copied to clipboard',
      clipboardCutDone: 'Cut to clipboard',
      clipboardWriteFailed: 'Could not write to the clipboard. Press {shortcut} instead.',
      clipboardEmpty: 'The clipboard is empty. Press {shortcut} to paste.',
      clipboardReadBlocked: 'The clipboard cannot be read here. Press {shortcut} to paste.',
      protectedFolderHint: 'Tutor folder: AI cannot modify',
      aiOptimizeNote: 'AI optimize note',
      aiOrganizeFolders: 'AI organize folders',
      aiMenuTitle: 'AI optimize',
      aiActionProofread: 'Proofread typos',
      aiActionStructure: 'Restructure headings',
      aiActionFormat: 'Fix formatting',
      aiActionSummary: 'Condense summary',
      aiOptimizeTitle: 'Preview AI suggestion',
      aiOrganizeTitle: 'Preview folder organization',
      aiModelLabel: 'Model: {model}',
      aiApply: 'Apply',
      aiApplied: 'Applied',
      aiStalePreview: 'The note changed while AI was working. Generate the preview again.',
      aiCancel: 'Cancel',
      aiApplying: 'Applying...',
      aiFailed: 'AI request failed',
      aiUnavailable: 'AI model is not configured yet. Pick a model in the chat composer first.',
      aiProtectedTooltip: 'Tutor folder: AI cannot modify it',
      aiProtectedNotice: 'This note is in the protected tutor folder; AI cannot change it.',
      aiNoChanges: 'No changes suggested.',
      aiPlanEmpty: 'The folder structure already looks fine; no changes suggested.',
      aiSkipped: 'Skipped {count} unsafe suggestion(s).',
      aiApplyResult: 'Applied: {applied}; skipped: {skipped}; failed: {failed}.',
      aiWorking: 'AI is working…',
      aiCreateFolder: 'Create folder: {path}',
      aiMoveNote: 'Move: {from} → {to}',
      aiRenameNote: 'Rename: {from} → {to}',
      aiDiffLabel: 'Suggested changes',
      toolUndo: 'Undo',
      toolRedo: 'Redo',
      boldPlaceholder: 'bold text',
      italicPlaceholder: 'italic text',
      strikePlaceholder: 'struck text',
      linkText: 'link text',
      linkUrl: 'https://',
      imageAlt: 'description',
      imageUrl: 'https://',
      codePlaceholder: 'code',
      tableHeader: 'Column',
      tableCell: 'Cell',
      copy: 'Copy Markdown',
      copied: 'Markdown copied',
      copyFailed: 'Copy failed',
      codeBlockCopy: 'Copy code',
      codeBlockCopied: 'Code copied',
      codeBlockCopyFailed: 'Could not copy code',
      mermaidLabel: 'Mermaid diagram',
      mermaidLoading: 'Rendering Mermaid diagram…',
      mermaidError: 'Could not render Mermaid diagram',
      download: 'Download .md',
      downloadSaved: 'Saved to {path}',
      downloadFailed: 'Download failed: {error}',
      revealDownload: 'Show in Finder / File Explorer',
      downloadRevealFailed: 'Could not open the file manager: {error}',
      deleteNote: 'Delete note',
      deleteFolder: 'Delete folder',
      deleteNoteTitle: 'Delete this note?',
      deleteNoteBody: '“{name}” will be removed. This cannot be undone.',
      deleteFolderTitle: 'Delete this folder?',
      deleteFolderBody: '“{name}” and {count} notes will be removed. This cannot be undone.',
      cancel: 'Cancel',
      confirmDelete: 'Delete',
      rename: 'Rename',
      addNoteHere: 'Add a note here',
      addSubfolder: 'Add subfolder',
      expand: 'Expand',
      collapse: 'Collapse',
      searchCount: 'Results: {count}',
      searchNoResults: 'No notes match “{query}”.',
      searchResults: 'Search results',
      searchHint: 'Search titles and note text.',
      storageHint: 'Notes are Markdown files in the storage folder on this device. Use the gear to change the folder.',
      treeLabel: 'Notebook folders',
      editorLabel: 'Note editor',
      savedNotice: 'Saved',
      deletedNotice: 'Deleted',
      movedNotice: 'Moved',
      moveHint: 'Drag a note onto a folder to move it.',
      hideTree: 'Hide contents',
      showTree: 'Show contents',
      resizeTree: 'Resize contents',
      welcomeTitle: 'Getting started',
      formattingLabel: 'Formatting',
      viewLabel: 'View',
      welcomeContent:
        "# Welcome to Notebook\n\nThis is a **Markdown** note. Edit it here directly.\n\n## What you can do\n\n- Create folders in the tree to organize notes\n- Add headings, lists, tables and code from the toolbar\n- Press `⌘B` / `Ctrl+B` for bold, and `⌘S` / `Ctrl+S` to save now\n- Switch between the WYSIWYG editor and the Markdown source view\n\n> Notes are Markdown files in the storage folder on this device.\n",
    };

    const zh = {
      panel: '笔记本',
      title: '笔记本',
      subtitle: '用文件夹整理 Markdown 笔记。',
      newNote: '新增笔记',
      newFolder: '新增文件夹',
      searchPlaceholder: '搜索笔记',
      clearSearch: '清除搜索',
      notebookRoot: '笔记本',
      untitledNote: '未命名笔记',
      untitledFolder: '新建文件夹',
      noteCount: '{count} 篇笔记',
      folderCount: '{count} 个文件夹',
      emptyTitle: '写下第一篇笔记',
      emptyHint: '笔记以 Markdown 保存。在左侧建立文件夹，把相关笔记放在一起。',
      markdownHint: '支持 Markdown：# 标题、**粗体**、- 列表、`代码` 与表格。',
      folderEmptyHint: '这个文件夹还没有笔记。',
      recentNotes: '最近更新',
      titlePlaceholder: '笔记标题',
      editorPlaceholder: '开始输入…',
      saving: '保存中…',
      savedAt: '已保存 {time}',
      saveFailed: '保存失败，请再试一次。',
      loadFailed: '无法载入这篇笔记。',
      loadingNotebook: '正在载入笔记本…',
      loadingNote: '正在载入笔记…',
      storageUnavailable: '文件存储不可用',
      storageUnavailableHint: '笔记本无法连接到数据夹。请重试，或检查存储设置。',
      retry: '重试',
      conflictTitle: '此笔记已在磁盘上被变更。',
      conflictKeepLocal: '保留我的',
      conflictUseDisk: '使用磁盘版本',
      settingsSwitchProvider: '启用后会关闭 {from}。',
      settingsOpen: '存储设置',
      settingsTitle: '存储设置',
      settingsClose: '关闭',
      settingsSubtitle: '选择笔记的存放位置与同步方式。',
      settingsTabLocal: '本地',
      settingsTabGoogle: 'Google 云盘',
      settingsTabGithub: 'GitHub',
      settingsTabWebdav: 'WebDAV',
      settingsTabS3: 'S3',
      settingsTabHelp: '设置说明',
      settingsTabNotes: '笔记',
      settingsNotesHeading: '笔记默认设置',
      settingsDefaultMode: '默认视图',
      settingsModeWysiwyg: '所见即所得编辑器',
      settingsModeMarkdown: 'Markdown 源码',
      settingsFontSize: '编辑区字号（px）',
      settingsLineWidth: '编辑区行宽（px）',
      settingsLineWidthAuto: '自动（auto）',
      settingsLineWidthCustom: '自定义 px',
      settingsLineWidthHint: '自动会跟随编辑区宽度，大屏幕最多 1040px；自定义可设定 480–1200px。',
      settingsAutosaveMs: '自动保存间隔（毫秒）',
      settingsSort: '笔记排序',
      settingsSortUpdatedDesc: '更新时间（新→旧）',
      settingsSortUpdatedAsc: '更新时间（旧→新）',
      settingsSortTitleAsc: '标题（A-Z）',
      settingsSortTitleDesc: '标题（Z-A）',
      settingsTemplate: '新笔记模板',
      settingsTemplateHint: '新建笔记时使用。支持 {{title}} 与 {{date}}。',
      settingsAiModel: 'AI 模型',
      settingsAiModelHint: 'AI 优化与整理使用的模型。只列出目前登录或已设置的 AI；默认跟随对话窗口左下角选择的模型。',
      settingsAiFollow: '跟随对话窗口模型',
      settingsAiFollowCurrent: '当前：{model}',
      settingsAiUnavailablePinned: '所选模型目前不可用；AI 将改用对话窗口的模型。',
      settingsAiLoading: '正在加载可用模型…',
      settingsAiEmpty: '目前没有可用的 AI 模型。',
      settingsAiLoadError: '无法获取 AI 模型列表。',
      settingsAiSearchPlaceholder: '搜索模型…',
      settingsAiSearchClear: '清除搜索',
      settingsAiSearchEmpty: '没有匹配的模型。',
      settingsAiRetry: '重试',
      settingsAiReload: '刷新模型列表',
      settingsAiProviderAccount: 'DeepSeek 账号',
      settingsAiGroupFailure: '无法加载 {name}：{message}',
      settingsAboutHeading: '关于',
      settingsAboutNotebook: '笔记本版本',
      settingsAboutTiptap: 'TipTap 版本',
      settingsAboutUpdate: 'TipTap 更新',
      settingsAboutNotChecked: '尚未检查',
      settingsAboutUpToDate: '已是最新版本',
      settingsAboutUpdateAvailable: '有可用更新：{version}',
      settingsAboutUpdateHint: 'TipTap 已打包进插件；下方按钮会触发 GitHub Actions 更新工作流：更新 TipTap、重新构建、运行检查，并开 PR 到 dev。不会直接发版。',
      settingsCheckUpdate: '检查 TipTap 更新',
      settingsCheckingUpdate: '检查中…',
      settingsUpdateCheckFailed: '检查失败：{error}',
      settingsStartUpdate: '立即更新并发布',
      settingsStartingUpdate: '正在触发工作流…',
      settingsUpdateConfirmTitle: '要触发 TipTap 更新工作流吗？',
      settingsUpdateConfirmVersions: '当前版本 {current} → 目标版本 {target}',
      settingsUpdateConfirmBody: '这会在 dev 上运行 GitHub Actions 的 update-editor 工作流：更新 TipTap、重新构建前端 bundle、运行检查、推送 chore/update-tiptap-{target} 分支并开 PR 到 dev。不会直接发版；PR 合并并完成发布后才会生效。',
      settingsUpdateConfirmAction: '触发工作流',
      settingsUpdateQueued: '已触发——等待 GitHub Actions runner…',
      settingsUpdateDispatched: '已触发——请打开 GitHub Actions 页面查看进度。',
      settingsUpdateInProgress: '执行中——GitHub Actions 正在更新、重新构建并开 PR…',
      settingsUpdateSucceeded: '成功——更新工作流已完成，请检视并合并它开的 PR。',
      settingsUpdateFailed: '更新工作流失败或被取消。请打开 run 链接查看原因，之后可再试一次。',
      settingsUpdateManual: '无法自动触发（{reason}）。已为你打开 GitHub Actions 页面，请在上面按「Run workflow」。',
      settingsUpdateOpenRun: '打开这次 workflow run',
      settingsUpdateOpenActions: '打开 GitHub Actions 页面',
      settingsUpdateStatusError: '无法刷新工作流状态：{error}',
      settingsUpdateStartError: '无法触发更新工作流：{error}',
      settingsPathLabel: '笔记本文件夹',
      settingsBrowse: '浏览…',
      settingsSubfolder: '创建 dsh-notebook 子文件夹',
      settingsValidate: '验证文件夹',
      settingsValidating: '检查中…',
      settingsValidationOk: '文件夹可用。',
      settingsValidationMissing: '文件夹尚不存在，保存时会创建。',
      settingsValidationError: '文件夹不可用。',
      settingsSearchLabel: '搜索',
      settingsSearchAuto: '自动',
      settingsSearchRipgrep: 'ripgrep',
      settingsSearchOff: '关闭',
      settingsSearchFts: 'SQLite FTS 索引',
      settingsSearchHint: '自动模式在 2,000 篇以下使用 ripgrep，超过时使用 SQLite FTS。',
      settingsIndexUnknown: '无法取得索引状态。',
      settingsIndexStatus: '{notes} 篇，模式 {mode}，建立于 {time}',
      settingsIndexBuilding: '建立中…',
      settingsRebuildIndex: '重建索引',
      settingsSyncStatus: '{provider}：{pending} 项待同步，上次同步 {time}',
      settingsSyncNever: '从未',
      settingsSyncStatusUnknown: '无法取得同步状态。',
      settingsSyncNow: '立即同步',
      settingsSyncRunning: '同步中…',
      settingsSyncSucceeded: '同步完成：拉取 {pulled}、推送 {pushed}、冲突 {conflicts}。',
      settingsSyncFailed: '同步失败：',
      settingsEnableSync: '启用此同步',
      settingsProviderEnabled: '使用中',
      settingsTestConnection: '测试连线',
      settingsTesting: '测试中…',
      settingsTestSavedHint: '测试使用已保存的设置；改动字段后请先保存。',
      settingsSecretSet: '已设置',
      settingsSecretKeep: '已设置；留空保留',
      settingsOwner: '拥有者',
      settingsRepo: '仓库',
      settingsBranch: '分支',
      settingsPathPrefix: '路径前缀',
      settingsToken: 'Personal access token',
      settingsAllowPublic: '允许公开仓库',
      settingsClientId: 'OAuth 客户端 ID',
      settingsClientSecret: 'OAuth 客户端密钥',
      settingsRefreshToken: 'Refresh token',
      settingsFolderId: '文件夹 ID（选填）',
      settingsMode: '授权方式',
      settingsModeOauth: 'OAuth 用户授权',
      settingsModeService: 'Service account（尚未提供）',
      settingsBaseUrl: '服务器 URL',
      settingsUsername: '使用者名称',
      settingsWebdavSecret: 'WebDAV 密码',
      settingsRemotePath: '远端路径',
      settingsEndpoint: 'Endpoint',
      settingsRegion: 'Region',
      settingsBucket: 'Bucket',
      settingsPrefix: '前缀',
      settingsAccessKey: 'Access key ID',
      settingsSecretKey: 'Secret access key',
      settingsProviderDisabled: '未设置',
      settingsHelpIntro: '每个字段旁的 ? 会直接跳到下方对应的教学段落；点开各储存方式可看完整步骤。',
      settingsGuideFit: '适合谁',
      settingsGuidePrepare: '事前准备',
      settingsGuideSteps: '逐步设置',
      settingsGuideFields: '字段填写范例',
      settingsGuideField: '字段',
      settingsGuideExample: '范例值',
      settingsGuideNote: '说明',
      settingsGuideErrors: '常见错误',
      settingsGuideCause: '原因',
      settingsGuideFix: '解法',
      settingsGuideFieldHelp: '查看「{field}」的完整教学',
      settingsHelpLocal: '本地文件夹\n- 选择任意绝对路径（或输入 ~/...）。\n- 文件夹不存在时会在保存后创建。\n- dsh-learning-tutor 可以指向同一个文件夹。',
      settingsHelpGoogle: 'Google 云盘\n- 在 Google Cloud Console 建立 OAuth 客户端。\n- 启用 Drive API，scope 使用 drive.file。\n- 测试模式的 refresh token 可能 7 天后失效。',
      settingsHelpGithub: 'GitHub\n- 建立具有 repo scope 的 personal access token。\n- 默认只允许私有仓库；公开仓库需要明确勾选。\n- token 写入 secrets，不会写进 settings.json。',
      settingsHelpWebdav: 'WebDAV\n- 输入集合 URL，例如 https://cloud.example.com/remote.php/dav/files/user。\n- 供应商支持时请使用应用密码。\n- 笔记本路径会建立在该 URL 下。',
      settingsHelpS3: 'S3 兼容存储\n- 支持 AWS S3、Cloudflare R2 与 MinIO。\n- 使用只允许该 bucket 与 prefix 的 access key。\n- prefix 会在第一次同步时建立。',
      settingsViewFull: '查看完整教学',
      settingsSave: '保存并应用',
      settingsSaving: '保存中…',
      settingsSaved: '没有未保存的变更',
      settingsDirty: '有未保存的变更',
      settingsSaveFailed: '无法保存设置。',
      settingsLoadFailed: '无法载入设置。',
      settingsDiscardTitle: '放弃未保存的变更？',
      settingsDiscardBody: '你对存储设置的变更会丢失。',
      settingsDiscardConfirm: '放弃',
      settingsPickerUnavailable: '此环境没有文件夹选择器，请直接输入路径。',
      settingsCurrentRoot: '目前文件夹：{dir}',
      helpDirTitle: '文件夹路径',
      helpDirText: '存放笔记的绝对路径（或 ~/...）。不存在时会在保存后创建。',
      helpSubfolderTitle: '子文件夹',
      helpSubfolderText: '启用后笔记放在 <选择的文件夹>/dsh-notebook，父文件夹中的其他文件不会被混在一起。',
      helpSearchTitle: '搜索模式',
      helpSearchText: '自动模式在 2,000 篇以上使用 SQLite FTS，以下使用 ripgrep。大量汇入后可在「本地」分页重建索引。',
      characters: '{count} 个字符',
      lines: '{count} 行',
      updatedAt: '更新于 {time}',
      viewEdit: '编辑',
      viewSplit: '分屏',
      viewPreview: '预览',
      toolBold: '粗体',
      toolItalic: '斜体',
      toolStrike: '删除线',
      toolH1: '一级标题',
      toolH2: '二级标题',
      toolH3: '三级标题',
      toolParagraph: '正文',
      toolUnderline: '下划线',
      toolFullscreen: '全屏',
      toolExitFullscreen: '退出全屏',
      viewSource: 'Markdown 源码',
      sourceHint: '直接编辑 Markdown，应用后会重新渲染。',
      applySource: '应用',
      linkDialogTitle: '插入链接',
      imageDialogTitle: '插入图片',
      urlLabel: '网址',
      linkTextLabel: '链接文字',
      altLabel: '替代文本',
      optional: '选填',
      insert: '插入',
      fullscreenFailed: '此环境不支持全屏。',
      toolQuote: '引用',
      toolUl: '无序列表',
      toolOl: '有序列表',
      toolTask: '待办清单',
      toolCode: '行内代码',
      toolCodeBlock: '代码块',
      toolLink: '链接',
      toolImage: '图片',
      toolTable: '表格',
      toolHr: '分割线',
      toolMore: '更多',
      toolH4: '标题 4',
      toolH5: '标题 5',
      toolH6: '标题 6',
      toolAlignLeft: '左对齐',
      toolAlignCenter: '居中',
      toolAlignRight: '右对齐',
      toolAlignJustify: '两端对齐',
      toolHighlight: '高亮',
      toolTextColor: '文字颜色',
      toolColorClear: '默认颜色',
      toolSuperscript: '上标',
      toolSubscript: '下标',
      toolClearFormatting: '清除格式',
      tableMenuLabel: '表格操作',
      tableAddRowBefore: '在上方插入行',
      tableAddRowAfter: '在下方插入行',
      tableAddColumnBefore: '在左侧插入列',
      tableAddColumnAfter: '在右侧插入列',
      tableDeleteRow: '删除行',
      tableDeleteColumn: '删除列',
      tableDeleteTable: '删除表格',
      tableMergeCells: '合并单元格',
      tableSplitCell: '拆分单元格',
      tableToggleHeaderRow: '切换标题行',
      clipboardCut: '剪切',
      clipboardCopy: '复制',
      clipboardPaste: '粘贴',
      clipboardPastePlain: '粘贴为纯文本',
      clipboardCopied: '已复制到剪贴板',
      clipboardCutDone: '已剪切到剪贴板',
      clipboardWriteFailed: '无法写入剪贴板，请改用 {shortcut}。',
      clipboardEmpty: '剪贴板是空的，请改用 {shortcut} 粘贴。',
      clipboardReadBlocked: '无法读取剪贴板，请改用 {shortcut} 粘贴。',
      protectedFolderHint: '小老师文件夹：AI 不可修改',
      aiOptimizeNote: 'AI 优化笔记',
      aiOrganizeFolders: 'AI 整理文件夹',
      aiMenuTitle: 'AI 优化',
      aiActionProofread: '校对错字',
      aiActionStructure: '重排标题结构',
      aiActionFormat: '修正格式',
      aiActionSummary: '精简摘要',
      aiOptimizeTitle: '预览 AI 建议',
      aiOrganizeTitle: '预览文件夹整理方案',
      aiModelLabel: '模型：{model}',
      aiApply: '套用',
      aiApplied: '已套用',
      aiStalePreview: 'AI 處理期間筆記已變更，請重新產生預覽。',
      aiCancel: '取消',
      aiApplying: '套用中…',
      aiFailed: 'AI 请求失败',
      aiUnavailable: '尚未设置 AI 模型。请先在对话框左下方选择模型。',
      aiProtectedTooltip: '小老师文件夹：AI 不可修改',
      aiProtectedNotice: '这篇笔记在小老师保护文件夹中，AI 不可修改。',
      aiNoChanges: '没有建议的变更。',
      aiPlanEmpty: '目前文件夹结构已合适，没有建议的变更。',
      aiSkipped: '已略过 {count} 项不安全的建议。',
      aiApplyResult: '已套用：{applied}；略过：{skipped}；失败：{failed}。',
      aiWorking: 'AI 正在處理…',
      aiCreateFolder: '建立文件夹：{path}',
      aiMoveNote: '移动：{from} → {to}',
      aiRenameNote: '重新命名：{from} → {to}',
      aiDiffLabel: '建议的变更',
      toolUndo: '撤销',
      toolRedo: '重做',
      boldPlaceholder: '粗体文字',
      italicPlaceholder: '斜体文字',
      strikePlaceholder: '删除线文字',
      linkText: '链接文字',
      linkUrl: 'https://',
      imageAlt: '图片说明',
      imageUrl: 'https://',
      codePlaceholder: '代码',
      tableHeader: '栏',
      tableCell: '内容',
      copy: '复制 Markdown',
      copied: '已复制 Markdown',
      copyFailed: '复制失败',
      codeBlockCopy: '复制代码',
      codeBlockCopied: '已复制代码',
      codeBlockCopyFailed: '复制代码失败',
      mermaidLabel: 'Mermaid 图表',
      mermaidLoading: '正在渲染 Mermaid 图表…',
      mermaidError: 'Mermaid 图表渲染失败',
      download: '下载 .md',
      downloadSaved: '已存到 {path}',
      downloadFailed: '下载失败：{error}',
      revealDownload: '在 Finder／文件资源管理器中显示',
      downloadRevealFailed: '无法打开文件管理器：{error}',
      deleteNote: '删除笔记',
      deleteFolder: '删除文件夹',
      deleteNoteTitle: '删除这篇笔记？',
      deleteNoteBody: '「{name}」将被移除，此操作无法恢复。',
      deleteFolderTitle: '删除这个文件夹？',
      deleteFolderBody: '「{name}」及其中 {count} 篇笔记将被移除，此操作无法恢复。',
      cancel: '取消',
      confirmDelete: '删除',
      rename: '重命名',
      addNoteHere: '在这里新增笔记',
      addSubfolder: '新增子文件夹',
      expand: '展开',
      collapse: '收起',
      searchCount: '{count} 项结果',
      searchNoResults: '没有符合「{query}」的笔记。',
      searchResults: '搜索结果',
      searchHint: '搜索标题与笔记内容。',
      storageHint: '笔记是此设备存储文件夹中的 Markdown 文件；可用齿轮更换文件夹。',
      treeLabel: '笔记本文件夹',
      editorLabel: '笔记编辑器',
      savedNotice: '已保存',
      deletedNotice: '已删除',
      movedNotice: '已移动',
      moveHint: '把笔记拖到文件夹上即可移动。',
      hideTree: '收起目录',
      showTree: '展开目录',
      resizeTree: '调整目录宽度',
      welcomeTitle: '开始使用',
      formattingLabel: '格式工具',
      viewLabel: '视图',
      welcomeContent:
        '# 欢迎使用笔记本\n\n这是一篇 **Markdown** 笔记，直接在这里编辑即可。\n\n## 可以做什么\n\n- 在左侧建立文件夹整理笔记\n- 用工具栏插入标题、列表、表格与代码\n- 按 `⌘B` / `Ctrl+B` 套用粗体，按 `⌘S` / `Ctrl+S` 立即保存\n- 切换所见即所得编辑器与 Markdown 源码视图\n\n> 笔记是此设备存储文件夹中的 Markdown 文件。\n',
    };

    const zhTW = {
      panel: '筆記本',
      title: '筆記本',
      subtitle: '用資料夾整理 Markdown 筆記。',
      newNote: '新增筆記',
      newFolder: '新增資料夾',
      searchPlaceholder: '搜尋筆記',
      clearSearch: '清除搜尋',
      notebookRoot: '筆記本',
      untitledNote: '未命名筆記',
      untitledFolder: '新增資料夾',
      noteCount: '{count} 篇筆記',
      folderCount: '{count} 個資料夾',
      emptyTitle: '開始寫第一篇筆記',
      emptyHint: '筆記以 Markdown 儲存。在左側建立資料夾，把相關筆記放在一起。',
      markdownHint: '支援 Markdown：# 標題、**粗體**、- 清單、`程式碼` 與表格。',
      folderEmptyHint: '這個資料夾還沒有筆記。',
      recentNotes: '最近更新',
      titlePlaceholder: '筆記標題',
      editorPlaceholder: '開始輸入…',
      saving: '儲存中…',
      savedAt: '已儲存 {time}',
      saveFailed: '儲存失敗，請再試一次。',
      loadFailed: '無法載入這篇筆記。',
      loadingNotebook: '正在載入筆記本…',
      loadingNote: '正在載入筆記…',
      storageUnavailable: '檔案儲存不可用',
      storageUnavailableHint: '筆記本無法連線到資料夾。請重試，或檢查儲存設定。',
      retry: '重試',
      conflictTitle: '此筆記已在磁碟上被變更。',
      conflictKeepLocal: '保留我的',
      conflictUseDisk: '使用磁碟版本',
      settingsSwitchProvider: '啟用後會關閉 {from}。',
      settingsOpen: '儲存設定',
      settingsTitle: '儲存設定',
      settingsClose: '關閉',
      settingsSubtitle: '選擇筆記的存放位置與同步方式。',
      settingsTabLocal: '本地',
      settingsTabGoogle: 'Google 雲盤',
      settingsTabGithub: 'GitHub',
      settingsTabWebdav: 'WebDAV',
      settingsTabS3: 'S3',
      settingsTabHelp: '設定說明',
      settingsTabNotes: '筆記',
      settingsNotesHeading: '筆記預設設定',
      settingsDefaultMode: '預設檢視模式',
      settingsModeWysiwyg: '所見即所得編輯器',
      settingsModeMarkdown: 'Markdown 原始碼',
      settingsFontSize: '編輯區字級（px）',
      settingsLineWidth: '編輯區行寬（px）',
      settingsLineWidthAuto: '自動（auto）',
      settingsLineWidthCustom: '自訂 px',
      settingsLineWidthHint: '自動會跟隨編輯區寬度，大螢幕最多 1040px；自訂可設定 480–1200px。',
      settingsAutosaveMs: '自動儲存間隔（毫秒）',
      settingsSort: '筆記排序',
      settingsSortUpdatedDesc: '更新時間（新→舊）',
      settingsSortUpdatedAsc: '更新時間（舊→新）',
      settingsSortTitleAsc: '標題（A-Z）',
      settingsSortTitleDesc: '標題（Z-A）',
      settingsTemplate: '新筆記範本',
      settingsTemplateHint: '新建筆記時使用。支援 {{title}} 與 {{date}}。',
      settingsAiModel: 'AI 模型',
      settingsAiModelHint: 'AI 優化與整理使用的模型。只列出目前登入或已設定的 AI；預設跟隨對話視窗左下角所選的模型。',
      settingsAiFollow: '跟隨對話視窗模型',
      settingsAiFollowCurrent: '目前：{model}',
      settingsAiUnavailablePinned: '所選模型目前不可用；AI 將改用對話視窗的模型。',
      settingsAiLoading: '正在載入可用模型…',
      settingsAiEmpty: '目前沒有可用的 AI 模型。',
      settingsAiLoadError: '無法取得 AI 模型清單。',
      settingsAiSearchPlaceholder: '搜尋模型…',
      settingsAiSearchClear: '清除搜尋',
      settingsAiSearchEmpty: '沒有符合的模型。',
      settingsAiRetry: '重試',
      settingsAiReload: '重新整理模型清單',
      settingsAiProviderAccount: 'DeepSeek 帳號',
      settingsAiGroupFailure: '無法載入 {name}：{message}',
      settingsAboutHeading: '關於',
      settingsAboutNotebook: '筆記本版本',
      settingsAboutTiptap: 'TipTap 版本',
      settingsAboutUpdate: 'TipTap 更新',
      settingsAboutNotChecked: '尚未檢查',
      settingsAboutUpToDate: '已是最新版本',
      settingsAboutUpdateAvailable: '有可用更新：{version}',
      settingsAboutUpdateHint: 'TipTap 會打包進外掛。下方按鈕會觸發 GitHub Actions 更新工作流：更新 TipTap、重新建置、跑檢查，並開 PR 到 dev。不會直接發版。',
      settingsCheckUpdate: '檢查 TipTap 更新',
      settingsCheckingUpdate: '檢查中…',
      settingsUpdateCheckFailed: '檢查失敗：{error}',
      settingsStartUpdate: '立即更新並發版',
      settingsStartingUpdate: '正在觸發工作流…',
      settingsUpdateConfirmTitle: '要觸發 TipTap 更新工作流嗎？',
      settingsUpdateConfirmVersions: '目前版本 {current} → 目標版本 {target}',
      settingsUpdateConfirmBody: '這會在 dev 上執行 GitHub Actions 的 update-editor 工作流：更新 TipTap、重新建置前端 bundle、跑檢查、推送 chore/update-tiptap-{target} 分支並開 PR 到 dev。不會直接發版；PR 合併並完成發版後才會生效。',
      settingsUpdateConfirmAction: '觸發工作流',
      settingsUpdateQueued: '已觸發——等待 GitHub Actions runner…',
      settingsUpdateDispatched: '已觸發——請開啟 GitHub Actions 頁面查看進度。',
      settingsUpdateInProgress: '執行中——GitHub Actions 正在更新、重新建置並開 PR…',
      settingsUpdateSucceeded: '成功——更新工作流已完成，請檢視並合併它開的 PR。',
      settingsUpdateFailed: '更新工作流失敗或已取消。請開啟 run 連結查看原因，之後可再試一次。',
      settingsUpdateManual: '無法自動觸發（{reason}）。已為你開啟 GitHub Actions 頁面，請在上面按「Run workflow」。',
      settingsUpdateOpenRun: '開啟這次 workflow run',
      settingsUpdateOpenActions: '開啟 GitHub Actions 頁面',
      settingsUpdateStatusError: '無法重新整理工作流狀態：{error}',
      settingsUpdateStartError: '無法觸發更新工作流：{error}',
      settingsPathLabel: '筆記本資料夾',
      settingsBrowse: '瀏覽…',
      settingsSubfolder: '建立 dsh-notebook 子資料夾',
      settingsValidate: '驗證資料夾',
      settingsValidating: '檢查中…',
      settingsValidationOk: '資料夾可用。',
      settingsValidationMissing: '資料夾尚不存在，儲存時會建立。',
      settingsValidationError: '資料夾不可用。',
      settingsSearchLabel: '搜尋',
      settingsSearchAuto: '自動',
      settingsSearchRipgrep: 'ripgrep',
      settingsSearchOff: '關閉',
      settingsSearchFts: 'SQLite FTS 索引',
      settingsSearchHint: '自動模式在 2,000 篇以下使用 ripgrep，超過時使用 SQLite FTS。',
      settingsIndexUnknown: '無法取得索引狀態。',
      settingsIndexStatus: '{notes} 篇，模式 {mode}，建立於 {time}',
      settingsIndexBuilding: '建立中…',
      settingsRebuildIndex: '重建索引',
      settingsSyncStatus: '{provider}：{pending} 項待同步，上次同步 {time}',
      settingsSyncNever: '從未',
      settingsSyncStatusUnknown: '無法取得同步狀態。',
      settingsSyncNow: '立即同步',
      settingsSyncRunning: '同步中…',
      settingsSyncSucceeded: '同步完成：拉取 {pulled}、推送 {pushed}、衝突 {conflicts}。',
      settingsSyncFailed: '同步失敗：',
      settingsEnableSync: '啟用此同步',
      settingsProviderEnabled: '使用中',
      settingsTestConnection: '測試連線',
      settingsTesting: '測試中…',
      settingsTestSavedHint: '測試使用已儲存的設定；改動欄位後請先儲存。',
      settingsSecretSet: '已設定',
      settingsSecretKeep: '已設定；留空保留',
      settingsOwner: '擁有者',
      settingsRepo: '倉庫',
      settingsBranch: '分支',
      settingsPathPrefix: '路徑前綴',
      settingsToken: 'Personal access token',
      settingsAllowPublic: '允許公開倉庫',
      settingsClientId: 'OAuth 用戶端 ID',
      settingsClientSecret: 'OAuth 用戶端密鑰',
      settingsRefreshToken: 'Refresh token',
      settingsFolderId: '資料夾 ID（選填）',
      settingsMode: '授權方式',
      settingsModeOauth: 'OAuth 使用者授權',
      settingsModeService: 'Service account（尚未提供）',
      settingsBaseUrl: '伺服器 URL',
      settingsUsername: '使用者名稱',
      settingsWebdavSecret: 'WebDAV 密碼',
      settingsRemotePath: '遠端路徑',
      settingsEndpoint: 'Endpoint',
      settingsRegion: 'Region',
      settingsBucket: 'Bucket',
      settingsPrefix: '前綴',
      settingsAccessKey: 'Access key ID',
      settingsSecretKey: 'Secret access key',
      settingsProviderDisabled: '未設定',
      settingsHelpIntro: '每個欄位旁的 ? 會直接跳到下方對應的教學段落；點開各儲存方式可看完整步驟。',
      settingsGuideFit: '適合誰',
      settingsGuidePrepare: '事前準備',
      settingsGuideSteps: '逐步設定',
      settingsGuideFields: '欄位填寫範例',
      settingsGuideField: '欄位',
      settingsGuideExample: '範例值',
      settingsGuideNote: '說明',
      settingsGuideErrors: '常見錯誤',
      settingsGuideCause: '原因',
      settingsGuideFix: '解法',
      settingsGuideFieldHelp: '查看「{field}」的完整教學',
      settingsHelpLocal: '本地資料夾\n- 選擇任意絕對路徑（或輸入 ~/...）。\n- 資料夾不存在時會在儲存後建立。\n- dsh-learning-tutor 可以指向同一個資料夾。',
      settingsHelpGoogle: 'Google 雲盤\n- 在 Google Cloud Console 建立 OAuth 用戶端。\n- 啟用 Drive API，scope 使用 drive.file。\n- 測試模式的 refresh token 可能 7 天後失效。',
      settingsHelpGithub: 'GitHub\n- 建立具有 repo scope 的 personal access token。\n- 預設只允許私有倉庫；公開倉庫需要明確勾選。\n- token 寫入 secrets，不會寫進 settings.json。',
      settingsHelpWebdav: 'WebDAV\n- 輸入集合 URL，例如 https://cloud.example.com/remote.php/dav/files/user。\n- 供應商支援時請使用應用密碼。\n- 筆記本路徑會建立在該 URL 下。',
      settingsHelpS3: 'S3 相容儲存\n- 支援 AWS S3、Cloudflare R2 與 MinIO。\n- 使用只允許該 bucket 與 prefix 的 access key。\n- prefix 會在第一次同步時建立。',
      settingsViewFull: '查看完整教學',
      settingsSave: '儲存並套用',
      settingsSaving: '儲存中…',
      settingsSaved: '沒有未儲存的變更',
      settingsDirty: '有未儲存的變更',
      settingsSaveFailed: '無法儲存設定。',
      settingsLoadFailed: '無法載入設定。',
      settingsDiscardTitle: '放棄未儲存的變更？',
      settingsDiscardBody: '你對儲存設定的變更會遺失。',
      settingsDiscardConfirm: '放棄',
      settingsPickerUnavailable: '此環境沒有資料夾選擇器，請直接輸入路徑。',
      settingsCurrentRoot: '目前資料夾：{dir}',
      helpDirTitle: '資料夾路徑',
      helpDirText: '存放筆記的絕對路徑（或 ~/...）。不存在時會在儲存後建立。',
      helpSubfolderTitle: '子資料夾',
      helpSubfolderText: '啟用後筆記放在 <選擇的資料夾>/dsh-notebook，父資料夾中的其他檔案不會混在一起。',
      helpSearchTitle: '搜尋模式',
      helpSearchText: '自動模式在 2,000 篇以上使用 SQLite FTS，以下使用 ripgrep。大量匯入後可在「本地」分頁重建索引。',
      characters: '{count} 個字元',
      lines: '{count} 行',
      updatedAt: '更新於 {time}',
      viewEdit: '編輯',
      viewSplit: '分割',
      viewPreview: '預覽',
      toolBold: '粗體',
      toolItalic: '斜體',
      toolStrike: '刪除線',
      toolH1: '一級標題',
      toolH2: '二級標題',
      toolH3: '三級標題',
      toolParagraph: '內文',
      toolUnderline: '底線',
      toolFullscreen: '全螢幕',
      toolExitFullscreen: '結束全螢幕',
      viewSource: 'Markdown 原始碼',
      sourceHint: '直接編輯 Markdown，套用後會重新渲染。',
      applySource: '套用',
      linkDialogTitle: '插入連結',
      imageDialogTitle: '插入圖片',
      urlLabel: '網址',
      linkTextLabel: '連結文字',
      altLabel: '替代文字',
      optional: '選填',
      insert: '插入',
      fullscreenFailed: '此環境不支援全螢幕。',
      toolQuote: '引用',
      toolUl: '無序清單',
      toolOl: '有序清單',
      toolTask: '待辦清單',
      toolCode: '行內程式碼',
      toolCodeBlock: '程式碼區塊',
      toolLink: '連結',
      toolImage: '圖片',
      toolTable: '表格',
      toolHr: '分隔線',
      toolMore: '更多',
      toolH4: '標題 4',
      toolH5: '標題 5',
      toolH6: '標題 6',
      toolAlignLeft: '靠左對齊',
      toolAlignCenter: '置中對齊',
      toolAlignRight: '靠右對齊',
      toolAlignJustify: '左右對齊',
      toolHighlight: '螢光筆',
      toolTextColor: '文字顏色',
      toolColorClear: '預設顏色',
      toolSuperscript: '上標',
      toolSubscript: '下標',
      toolClearFormatting: '清除格式',
      tableMenuLabel: '表格操作',
      tableAddRowBefore: '在上方新增列',
      tableAddRowAfter: '在下方新增列',
      tableAddColumnBefore: '在左側新增欄',
      tableAddColumnAfter: '在右側新增欄',
      tableDeleteRow: '刪除列',
      tableDeleteColumn: '刪除欄',
      tableDeleteTable: '刪除表格',
      tableMergeCells: '合併儲存格',
      tableSplitCell: '分割儲存格',
      tableToggleHeaderRow: '切換標題列',
      clipboardCut: '剪下',
      clipboardCopy: '複製',
      clipboardPaste: '貼上',
      clipboardPastePlain: '純文字貼上',
      clipboardCopied: '已複製到剪貼簿',
      clipboardCutDone: '已剪下到剪貼簿',
      clipboardWriteFailed: '無法寫入剪貼簿，請改用 {shortcut}。',
      clipboardEmpty: '剪貼簿是空的，請改用 {shortcut} 貼上。',
      clipboardReadBlocked: '無法讀取剪貼簿，請改用 {shortcut} 貼上。',
      protectedFolderHint: '小老師資料夾：AI 不可修改',
      aiOptimizeNote: 'AI 優化筆記',
      aiOrganizeFolders: 'AI 整理資料夾',
      aiMenuTitle: 'AI 優化',
      aiActionProofread: '校對錯字',
      aiActionStructure: '重排標題結構',
      aiActionFormat: '修正格式',
      aiActionSummary: '精簡摘要',
      aiOptimizeTitle: '預覽 AI 建議',
      aiOrganizeTitle: '預覽資料夾整理方案',
      aiModelLabel: '模型：{model}',
      aiApply: '套用',
      aiCancel: '取消',
      aiApplying: '套用中…',
      aiFailed: 'AI 請求失敗',
      aiUnavailable: '尚未設定 AI 模型。請先在對話視窗左下方選擇模型。',
      aiProtectedTooltip: '小老師資料夾：AI 不可修改',
      aiProtectedNotice: '這篇筆記在小老師保護資料夾中，AI 不可修改。',
      aiNoChanges: '沒有建議的變更。',
      aiPlanEmpty: '目前資料夾結構已合適，沒有建議的變更。',
      aiSkipped: '已略過 {count} 項不安全的建議。',
      aiApplyResult: '已套用：{applied}；略過：{skipped}；失敗：{failed}。',
      aiWorking: 'AI 正在處理…',
      aiCreateFolder: '建立資料夾：{path}',
      aiMoveNote: '移動：{from} → {to}',
      aiRenameNote: '重新命名：{from} → {to}',
      aiDiffLabel: '建議的變更',
      toolUndo: '復原',
      toolRedo: '重做',
      boldPlaceholder: '粗體文字',
      italicPlaceholder: '斜體文字',
      strikePlaceholder: '刪除線文字',
      linkText: '連結文字',
      linkUrl: 'https://',
      imageAlt: '圖片說明',
      imageUrl: 'https://',
      codePlaceholder: '程式碼',
      tableHeader: '欄',
      tableCell: '內容',
      copy: '複製 Markdown',
      copied: '已複製 Markdown',
      copyFailed: '複製失敗',
      codeBlockCopy: '複製程式碼',
      codeBlockCopied: '已複製程式碼',
      codeBlockCopyFailed: '複製程式碼失敗',
      mermaidLabel: 'Mermaid 圖表',
      mermaidLoading: '正在渲染 Mermaid 圖表…',
      mermaidError: 'Mermaid 圖表渲染失敗',
      download: '下載 .md',
      downloadSaved: '已存到 {path}',
      downloadFailed: '下載失敗：{error}',
      revealDownload: '在 Finder／檔案總管中顯示',
      downloadRevealFailed: '無法開啟檔案總管：{error}',
      deleteNote: '刪除筆記',
      deleteFolder: '刪除資料夾',
      deleteNoteTitle: '刪除這篇筆記？',
      deleteNoteBody: '「{name}」將被移除，此操作無法復原。',
      deleteFolderTitle: '刪除這個資料夾？',
      deleteFolderBody: '「{name}」及其中 {count} 篇筆記將被移除，此操作無法復原。',
      cancel: '取消',
      confirmDelete: '刪除',
      rename: '重新命名',
      addNoteHere: '在這裡新增筆記',
      addSubfolder: '新增子資料夾',
      expand: '展開',
      collapse: '收起',
      searchCount: '{count} 項結果',
      searchNoResults: '沒有符合「{query}」的筆記。',
      searchResults: '搜尋結果',
      searchHint: '搜尋標題與筆記內容。',
      storageHint: '筆記是此裝置儲存資料夾中的 Markdown 檔；可用齒輪更換資料夾。',
      treeLabel: '筆記本資料夾',
      editorLabel: '筆記編輯器',
      savedNotice: '已儲存',
      deletedNotice: '已刪除',
      movedNotice: '已移動',
      moveHint: '把筆記拖到資料夾上即可移動。',
      hideTree: '收起目錄',
      showTree: '展開目錄',
      resizeTree: '調整目錄寬度',
      welcomeTitle: '開始使用',
      formattingLabel: '格式工具',
      viewLabel: '檢視',
      welcomeContent:
        '# 歡迎使用筆記本\n\n這是一篇 **Markdown** 筆記，直接在這裡編輯即可。\n\n## 可以做什麼\n\n- 在左側建立資料夾整理筆記\n- 用工具列插入標題、清單、表格與程式碼\n- 按 `⌘B` / `Ctrl+B` 套用粗體，按 `⌘S` / `Ctrl+S` 立即儲存\n- 切換所見即所得編輯器與 Markdown 原始碼檢視\n\n> 筆記是此裝置儲存資料夾中的 Markdown 檔案。\n',
    };

    /* ------------------------------------------------------------------ */
    /* Small utilities                                                     */
    /* ------------------------------------------------------------------ */

    let uidCounter = 0;
    function uid(prefix) {
      uidCounter += 1;
      return prefix + Date.now().toString(36) + '-' + uidCounter.toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    }

    function activeLocale() {
      try {
        return (typeof document !== 'undefined' && document.documentElement.lang) || undefined;
      } catch (error) {
        return undefined;
      }
    }

    function formatClock(timestamp) {
      try {
        return new Date(timestamp).toLocaleTimeString(activeLocale(), { hour: '2-digit', minute: '2-digit' });
      } catch (error) {
        return '';
      }
    }

    function formatStamp(timestamp) {
      try {
        return new Date(timestamp).toLocaleString(activeLocale(), {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
      } catch (error) {
        return '';
      }
    }

    function uniqueName(existing, base) {
      const taken = new Set(existing);
      if (!taken.has(base)) return base;
      let index = 2;
      while (taken.has(base + ' ' + index)) index += 1;
      return base + ' ' + index;
    }

    function useSnapshot(store) {
      const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot());
      React.useEffect(() => {
        setSnapshot(store.getSnapshot());
        return store.subscribe(() => setSnapshot(store.getSnapshot()));
      }, [store]);
      return snapshot;
    }

    function useDebouncedValue(value, delay) {
      const [debounced, setDebounced] = React.useState(value);
      React.useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(timer);
      }, [value, delay]);
      return debounced;
    }

    /* ------------------------------------------------------------------ */
    /* Persistence                                                         */
    /* ------------------------------------------------------------------ */

    /** Accept only the shapes this plugin writes; drop anything malformed and break folder cycles. */
    function normalizeData(raw) {
      const now = Date.now();
      const folders = [];
      const notes = [];
      if (raw && Array.isArray(raw.folders)) {
        for (const item of raw.folders) {
          if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
          if (folders.some((folder) => folder.id === item.id)) continue;
          folders.push({
            id: item.id,
            name: item.name.slice(0, 200),
            parentId: typeof item.parentId === 'string' ? item.parentId : null,
            createdAt: Number(item.createdAt) || now,
          });
        }
      }
      const folderIds = new Set(folders.map((folder) => folder.id));
      for (const folder of folders) {
        if (folder.parentId !== null && !folderIds.has(folder.parentId)) folder.parentId = null;
      }
      for (const folder of folders) {
        let cursor = folder.parentId;
        let guard = 0;
        while (cursor !== null && guard < 200) {
          if (cursor === folder.id) {
            folder.parentId = null;
            break;
          }
          const parent = folders.find((candidate) => candidate.id === cursor);
          if (!parent) {
            folder.parentId = null;
            break;
          }
          cursor = parent.parentId;
          guard += 1;
        }
      }
      if (raw && Array.isArray(raw.notes)) {
        for (const item of raw.notes) {
          if (!item || typeof item.id !== 'string') continue;
          if (notes.some((note) => note.id === item.id)) continue;
          const title = typeof item.title === 'string' && item.title.trim() !== '' ? item.title.slice(0, 200) : '';
          notes.push({
            id: item.id,
            title,
            folderId: typeof item.folderId === 'string' && folderIds.has(item.folderId) ? item.folderId : null,
            content: typeof item.content === 'string' ? item.content : '',
            createdAt: Number(item.createdAt) || now,
            updatedAt: Number(item.updatedAt) || Number(item.createdAt) || now,
          });
        }
      }
      const ui = raw && raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
      const activeNoteId =
        typeof ui.activeNoteId === 'string' && notes.some((note) => note.id === ui.activeNoteId) ? ui.activeNoteId : null;
      const activeFolderId =
        typeof ui.activeFolderId === 'string' && folderIds.has(ui.activeFolderId) ? ui.activeFolderId : null;
      const expanded = {};
      if (ui.expanded && typeof ui.expanded === 'object') {
        for (const key of Object.keys(ui.expanded)) {
          if (ui.expanded[key] === false) expanded[key] = false;
        }
      }
      const rawWidth = Number(ui.treeWidth);
      const treeWidth = Number.isFinite(rawWidth) ? Math.min(480, Math.max(200, Math.round(rawWidth))) : 272;
      return {
        folders,
        notes,
        activeNoteId,
        activeFolderId,
        expanded,
        seeded: ui.seeded === true,
        savedAt: Number(ui.savedAt) || null,
        treeCollapsed: ui.treeCollapsed === true,
        treeWidth,
      };
    }

    function readStoredData() {
      try {
        const text = window.localStorage.getItem(STORAGE_KEY);
        if (!text) return null;
        return JSON.parse(text);
      } catch (error) {
        return null;
      }
    }

    const UI_STORAGE_KEY = 'dsh.notebook.ui.v1';
    const MIGRATED_KEY = 'dsh.notebook.migrated';

    function safeStorageGet(key) {
      try {
        return window.localStorage.getItem(key);
      } catch (error) {
        return null;
      }
    }

    function safeStorageSet(key, value) {
      try {
        window.localStorage.setItem(key, value);
        return true;
      } catch (error) {
        return false;
      }
    }

    function pathParent(relative) {
      if (relative === null || relative === undefined || relative === '') return null;
      const index = relative.lastIndexOf('/');
      return index === -1 ? null : relative.slice(0, index);
    }

    function pathName(relative) {
      if (relative === null || relative === undefined || relative === '') return '';
      return relative.slice(relative.lastIndexOf('/') + 1);
    }

    function expandPathAncestors(relative, expanded) {
      let cursor = pathParent(relative);
      let guard = 0;
      while (cursor !== null && guard < 200) {
        expanded[cursor] = true;
        cursor = pathParent(cursor);
        guard += 1;
      }
      return expanded;
    }

    function errorMessage(error) {
      if (error === null || error === undefined) return 'Unknown error';
      return typeof error.message === 'string' && error.message !== '' ? error.message : String(error);
    }

    function readLegacyData() {
      const text = safeStorageGet(STORAGE_KEY);
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch (error) {
        return null;
      }
    }

    /**
     * Plugin-scoped notebook store backed by the Host `/notebook` RPC channel.
     * Paths are both the persisted identity and the UI id: folders use their
     * relative directory path and notes use their `.md` path.
     */
    function createNotebookStore(ctx, t) {
      const getConnection = () => {
        try {
          return ctx.get('connection');
        } catch (error) {
          return ctx.connection;
        }
      };
      const rpc = {
        async call(endpoint, payload, timeout = 20000) {
          const connection = getConnection();
          if (connection === null || connection === undefined || !connection.rpc || typeof connection.rpc.call !== 'function') {
            const failure = new Error('File storage is unavailable');
            failure.code = 'notebook/storage-unavailable';
            throw failure;
          }
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeout);
          try {
            const result = await connection.rpc.call('/api', 'notebook', { endpoint, payload }, controller.signal);
            if (result === null || result === undefined || result.ok !== true) {
              const failure = new Error(errorMessage(result?.error?.message || 'Notebook request failed'));
              failure.code = result?.error?.code || 'notebook/io';
              failure.details = result?.error?.details || {};
              throw failure;
            }
            return result.value;
          } finally {
            clearTimeout(timer);
          }
        },
      };

      let state = {
        folders: [],
        notes: [],
        activeNoteId: null,
        activeFolderId: null,
        expanded: {},
        treeCollapsed: false,
        treeWidth: 272,
        query: '',
        loading: true,
        storageError: null,
        noteLoading: false,
        noteError: null,
        dirty: false,
        saving: false,
        saveError: null,
        savedAt: null,
        syncError: null,
        searchResults: null,
        searchQuery: '',
        searchBusy: false,
        searchError: null,
        conflict: null,
        notesSettings: { ...DEFAULT_NOTES_SETTINGS },
      };
      const listeners = new Set();
      let disposed = false;
      let saveTimer = null;
      let saveTimerNoteId = null;
      let uiTimer = null;
      let pollTimer = null;
      let pollBusy = false;
      let searchTimer = null;
      let seedText = null;
      let initialSeed = null;
      let loadToken = 0;
      let initialized = false;
      // The just-created note's template body, so {{title}} can be re-expanded
      // if the user types the title before touching the body.
      let templateDraft = null;

      function emit() {
        for (const listener of Array.from(listeners)) {
          try {
            listener();
          } catch (error) {
            console.error('notebook listener failed', error);
          }
        }
      }

      function setState(patch) {
        state = Object.assign({}, state, patch);
        emit();
      }

      function folderById(id) {
        return state.folders.find((folder) => folder.id === id) || null;
      }

      function noteById(id) {
        return state.notes.find((note) => note.id === id) || null;
      }

      function uiSnapshot() {
        return {
          activeNoteId: state.activeNoteId,
          activeFolderId: state.activeFolderId,
          expanded: state.expanded,
          treeCollapsed: state.treeCollapsed,
          treeWidth: state.treeWidth,
        };
      }

      function persistUi() {
        if (uiTimer !== null) clearTimeout(uiTimer);
        uiTimer = setTimeout(() => {
          uiTimer = null;
          safeStorageSet(UI_STORAGE_KEY, JSON.stringify(uiSnapshot()));
        }, 250);
      }

      function loadUi() {
        let stored = null;
        const text = safeStorageGet(UI_STORAGE_KEY);
        if (text !== null) {
          try {
            stored = JSON.parse(text);
          } catch (error) {
            stored = null;
          }
        }
        if (stored === null) {
          const legacy = readLegacyData();
          stored = legacy && legacy.ui && typeof legacy.ui === 'object' ? legacy.ui : null;
        }
        if (stored === null || typeof stored !== 'object') return;
        const expanded = {};
        if (stored.expanded && typeof stored.expanded === 'object') {
          for (const key of Object.keys(stored.expanded)) {
            if (stored.expanded[key] === false) expanded[key] = false;
            else if (stored.expanded[key] === true) expanded[key] = true;
          }
        }
        const width = Number(stored.treeWidth);
        state = Object.assign({}, state, {
          activeNoteId: typeof stored.activeNoteId === 'string' ? stored.activeNoteId : null,
          activeFolderId: typeof stored.activeFolderId === 'string' ? stored.activeFolderId : null,
          expanded,
          treeCollapsed: stored.treeCollapsed === true,
          treeWidth: Number.isFinite(width) ? Math.min(480, Math.max(200, Math.round(width))) : 272,
        });
      }

      function mapTree(tree) {
        const folders = (Array.isArray(tree?.folders) ? tree.folders : []).map((entry) => ({
          id: entry.path,
          path: entry.path,
          name: pathName(entry.path),
          parentId: pathParent(entry.path),
        }));
        const previous = new Map(state.notes.map((note) => [note.path, note]));
        const notes = (Array.isArray(tree?.notes) ? tree.notes : []).map((entry) => {
          const old = previous.get(entry.path);
          return {
            id: entry.path,
            path: entry.path,
            title: entry.title,
            folderId: entry.folder,
            updatedAt: entry.updatedAt,
            bytes: entry.bytes,
            content: old ? old.content : undefined,
            version: old ? old.version : undefined,
            revision: old ? old.revision : 0,
          };
        });
        return { folders, notes };
      }

      async function refreshTree(options = {}) {
        const { selectActive = true } = options;
        const tree = await rpc.call('tree', {});
        const next = mapTree(tree);
        const folderIds = new Set(next.folders.map((folder) => folder.id));
        let activeNoteId = state.activeNoteId;
        let activeNote = next.notes.find((note) => note.id === activeNoteId) || null;
        if (activeNote === null) activeNoteId = null;
        let activeFolderId = state.activeFolderId;
        if (activeFolderId !== null && !folderIds.has(activeFolderId)) activeFolderId = null;
        let expanded = Object.assign({}, state.expanded);
        if (activeNote !== null) expandPathAncestors(activeNote.path, expanded);

        const activeChanged =
          activeNoteId !== null &&
          (activeNote === null ||
            state.notes.find((note) => note.id === activeNoteId)?.updatedAt !== activeNote.updatedAt);
        setState({ folders: next.folders, notes: next.notes, activeNoteId, activeFolderId, expanded });
        if (selectActive && activeNoteId !== null && (activeChanged || activeNote.content === undefined) && !state.dirty) {
          await loadNote(activeNoteId);
        }
        return next;
      }

      async function loadNote(id) {
        const token = ++loadToken;
        setState({ noteLoading: true, noteError: null });
        try {
          const data = await rpc.call('note.read', { path: id });
          if (token !== loadToken || disposed) return;
          setState({
            notes: state.notes.map((note) =>
              note.id === id
                ? Object.assign({}, note, {
                    content: data.content,
                    version: data.version,
                    updatedAt: data.updatedAt,
                    bytes: new TextEncoder().encode(data.content).length,
                  })
                : note,
            ),
            noteLoading: false,
            noteError: null,
          });
        } catch (error) {
          if (token !== loadToken || disposed) return;
          setState({ noteLoading: false, noteError: errorMessage(error) });
        }
      }

      function scheduleSave(noteId) {
        saveTimerNoteId = noteId;
        if (saveTimer !== null) clearTimeout(saveTimer);
        const delay = Math.max(300, Number(state.notesSettings?.autosaveMs) || SAVE_DELAY);
        saveTimer = setTimeout(() => {
          saveTimer = null;
          void saveNote(saveTimerNoteId);
        }, delay);
      }

      async function saveNote(noteId, forceBaseVersion) {
        if (disposed) return true;
        const note = noteById(noteId);
        if (note === null || note.content === undefined) return true;
        const content = note.content;
        setState({ saving: true, saveError: null });
        try {
          const result = await rpc.call('note.write', {
            path: noteId,
            content,
            baseVersion: forceBaseVersion === undefined ? note.version : forceBaseVersion,
          });
          const current = noteById(noteId);
          const stillDirty = current !== null && current.content !== content;
          setState({
            notes: state.notes.map((candidate) =>
              candidate.id === noteId
                ? Object.assign({}, candidate, {
                    version: result.version,
                    updatedAt: result.updatedAt,
                    bytes: new TextEncoder().encode(content).length,
                  })
                : candidate,
            ),
            saving: false,
            dirty: stillDirty,
            saveError: null,
            savedAt: Date.now(),
          });
          if (stillDirty) scheduleSave(noteId);
          return true;
        } catch (error) {
          if (error?.code === 'notebook/conflict') {
            setState({
              saving: false,
              dirty: true,
              saveError: 'conflict',
              conflict: {
                noteId,
                diskContent: typeof error?.details?.content === 'string' ? error.details.content : note.content,
                diskVersion: typeof error?.details?.version === 'string' ? error.details.version : note.version,
              },
            });
          } else {
            setState({ saving: false, dirty: true, saveError: errorMessage(error) });
          }
          return false;
        }
      }

      async function resolveConflictKeepLocal(noteId) {
        const current = state.conflict;
        if (current === null || current.noteId !== noteId) return;
        setState({ conflict: null, saveError: null });
        await saveNote(noteId, current.diskVersion);
      }

      function resolveConflictUseDisk(noteId) {
        const current = state.conflict;
        if (current === null || current.noteId !== noteId) return;
        setState({
          conflict: null,
          saveError: null,
          dirty: false,
          notes: state.notes.map((candidate) =>
            candidate.id === noteId
              ? Object.assign({}, candidate, {
                  content: current.diskContent,
                  version: current.diskVersion,
                  updatedAt: Date.now(),
                  revision: (candidate.revision || 0) + 1,
                })
              : candidate,
          ),
        });
      }

      async function flush() {
        if (saveTimer !== null) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        if (state.activeNoteId === null) return state.saveError === null;
        return saveNote(saveTimerNoteId ?? state.activeNoteId);
      }

      async function selectNote(id) {
        const note = noteById(id);
        if (note === null) return;
        if (state.dirty && state.activeNoteId !== null && state.activeNoteId !== id) {
          await flush();
        }
        const expanded = expandPathAncestors(note.folderId, Object.assign({}, state.expanded));
        setState({ activeNoteId: note.id, activeFolderId: note.folderId, expanded });
        persistUi();
        if (note.content === undefined) await loadNote(note.id);
      }

      function selectFolder(id) {
        if (id !== null && !folderById(id)) return;
        const expanded = id === null ? state.expanded : expandPathAncestors(id, Object.assign({}, state.expanded));
        if (state.dirty && state.activeNoteId !== null) void flush();
        setState({ activeFolderId: id, activeNoteId: null, expanded });
        persistUi();
      }

      function toggleFolder(id) {
        const expanded = Object.assign({}, state.expanded);
        expanded[id] = expanded[id] === false;
        setState({ expanded });
        persistUi();
      }

      async function createFolder(parentId) {
        const result = await rpc.call('folder.create', {
          parent: parentId === undefined || parentId === null ? null : parentId,
          name: seedText ? seedText.untitledFolder : t('untitledFolder'),
        });
        const folder = {
          id: result.path,
          path: result.path,
          name: pathName(result.path),
          parentId: pathParent(result.path),
        };
        const expanded = expandPathAncestors(folder.path, Object.assign({}, state.expanded));
        expanded[folder.path] = true;
        setState({
          folders: state.folders.concat(folder),
          expanded,
          activeFolderId: folder.path,
          activeNoteId: null,
        });
        persistUi();
        return folder;
      }

      async function renameFolder(id, name) {
        const trimmed = String(name || '').trim();
        if (trimmed === '') return;
        const result = await rpc.call('folder.rename', { path: id, name: trimmed });
        await refreshTree({ selectActive: false });
        const folder = folderById(result.path);
        if (folder !== null) {
          setState({ activeFolderId: folder.id });
        }
        persistUi();
        return folder;
      }

      async function deleteFolder(id) {
        await rpc.call('folder.delete', { path: id, recursive: true });
        if (state.activeFolderId === id || (state.activeNoteId !== null && state.activeNoteId.startsWith(id + '/'))) {
          setState({ activeNoteId: null, activeFolderId: pathParent(id) });
        }
        await refreshTree({ selectActive: false });
        persistUi();
      }

      async function createNote(folderId, title) {
        const folder = folderId === undefined ? state.activeFolderId : folderId;
        const result = await rpc.call('note.create', {
          folder: folder === null ? null : folder,
          title: title || (seedText ? seedText.untitledNote : t('untitledNote')),
        });
        const createdTitle = pathName(result.path).replace(/\.md$/i, '');
        const templateSource = state.notesSettings?.template || '';
        const templateDate = noteTemplateDate(new Date());
        const template = renderNoteTemplate(templateSource, createdTitle, templateDate);
        let content = '';
        let version = result.version;
        let updatedAt = result.updatedAt;
        if (template !== '') {
          const written = await rpc.call('note.write', { path: result.path, content: template, baseVersion: result.version });
          content = template;
          version = written.version;
          updatedAt = written.updatedAt ?? updatedAt;
        }
        templateDraft =
          template === '' ? null : { noteId: result.path, template: templateSource, date: templateDate, content: template };
        const note = {
          id: result.path,
          path: result.path,
          title: createdTitle,
          folderId: pathParent(result.path),
          updatedAt,
          bytes: content === '' ? 0 : new TextEncoder().encode(content).length,
          content,
          version,
        };
        const expanded = expandPathAncestors(note.path, Object.assign({}, state.expanded));
        setState({
          notes: [note].concat(state.notes),
          expanded,
          activeNoteId: note.id,
          activeFolderId: note.folderId,
        });
        persistUi();
        return note;
      }

      async function renameNote(id, title) {
        const trimmed = String(title || '').trim();
        if (trimmed === '') return;
        const before = noteById(id);
        const pending =
          before !== null &&
          templateDraft !== null &&
          templateDraft.noteId === id &&
          before.content === templateDraft.content
            ? templateDraft
            : null;
        const result = await rpc.call('note.rename', { path: id, title: trimmed });
        let templateWrite = null;
        if (pending !== null && before !== null && trimmed !== before.title) {
          const nextContent = renderNoteTemplate(pending.template, trimmed, pending.date);
          if (nextContent !== '' && nextContent !== before.content) {
            try {
              const written = await rpc.call('note.write', {
                path: result.path,
                content: nextContent,
                baseVersion: before.version,
              });
              templateWrite = {
                content: nextContent,
                version: written.version,
                updatedAt: written.updatedAt,
              };
            } catch (error) {
              // The rename already succeeded; keep the old template body.
            }
          }
        }
        if (pending !== null && templateWrite === null) templateDraft = null;
        if (result.path === id) {
          setState({
            notes: state.notes.map((note) => {
              if (note.id !== id) return note;
              const patch = { title: trimmed.slice(0, 120) };
              if (templateWrite !== null) {
                Object.assign(patch, {
                  content: templateWrite.content,
                  version: templateWrite.version,
                  updatedAt: templateWrite.updatedAt ?? note.updatedAt,
                  revision: (note.revision || 0) + 1,
                });
              }
              return Object.assign({}, note, patch);
            }),
          });
          return;
        }
        const note = before !== null ? before : noteById(id);
        if (note === null) return;
        const next = Object.assign({}, note, {
          id: result.path,
          path: result.path,
          title: pathName(result.path).replace(/\.md$/i, ''),
          folderId: pathParent(result.path),
        });
        if (templateWrite !== null) {
          next.content = templateWrite.content;
          next.version = templateWrite.version;
          next.updatedAt = templateWrite.updatedAt ?? next.updatedAt;
          next.revision = (next.revision || 0) + 1;
        }
        if (pending !== null && templateWrite !== null) {
          templateDraft = Object.assign({}, pending, { noteId: result.path, content: templateWrite.content });
        }
        setState({
          notes: state.notes.map((candidate) => (candidate.id === id ? next : candidate)),
          activeNoteId: state.activeNoteId === id ? next.id : state.activeNoteId,
        });
        persistUi();
      }

      function updateNoteContent(id, content) {
        const note = noteById(id);
        if (note === null) return;
        if (templateDraft !== null && templateDraft.noteId === id) templateDraft = null;
        setState({
          notes: state.notes.map((candidate) =>
            candidate.id === id ? Object.assign({}, candidate, { content, updatedAt: Date.now() }) : candidate,
          ),
          dirty: true,
          saveError: null,
        });
        scheduleSave(id);
      }

      function selectNextNote(afterId, folderId) {
        const pool = state.notes
          .filter((note) => note.folderId === folderId && note.id !== afterId)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        const fallback = state.notes
          .filter((note) => note.id !== afterId)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        return pool.length ? pool[0] : fallback.length ? fallback[0] : null;
      }

      async function deleteNote(id) {
        const note = noteById(id);
        if (note === null) return;
        await rpc.call('note.delete', { path: id });
        const next = selectNextNote(id, note.folderId);
        setState({
          notes: state.notes.filter((candidate) => candidate.id !== id),
          activeNoteId: next !== null ? next.id : null,
          activeFolderId: next !== null ? next.folderId : note.folderId,
        });
        persistUi();
        if (next !== null && next.content === undefined) await loadNote(next.id);
      }

      async function moveNote(id, folderId) {
        const note = noteById(id);
        if (note === null) return false;
        const target = folderId === null ? null : folderId;
        if (note.folderId === target) return false;
        const result = await rpc.call('note.move', { path: id, folder: target });
        const expanded = expandPathAncestors(result.path, Object.assign({}, state.expanded));
        const next = Object.assign({}, note, {
          id: result.path,
          path: result.path,
          folderId: pathParent(result.path),
          title: pathName(result.path).replace(/\.md$/i, ''),
        });
        setState({
          notes: state.notes.map((candidate) => (candidate.id === id ? next : candidate)),
          activeNoteId: state.activeNoteId === id ? next.id : state.activeNoteId,
          activeFolderId: next.folderId,
          expanded,
        });
        persistUi();
        return true;
      }

      function scheduleSearch(value) {
        const text = String(value || '');
        if (searchTimer !== null) {
          clearTimeout(searchTimer);
          searchTimer = null;
        }
        if (text.trim() === '') {
          setState({ searchResults: null, searchQuery: '', searchBusy: false, searchError: null });
          return;
        }
        setState({ searchQuery: text, searchBusy: true, searchError: null });
        searchTimer = setTimeout(() => {
          searchTimer = null;
          void rpc
            .call('index.search', { query: text, limit: 50, offset: 0 })
            .then((value) => {
              if (state.query !== text) return;
              const hits = (Array.isArray(value?.hits) ? value.hits : []).map((hit) => ({
                id: hit.path,
                path: hit.path,
                title: hit.title,
                folderId: pathParent(hit.path),
                snippet: hit.snippet || '',
                updatedAt: 0,
              }));
              setState({ searchResults: hits, searchBusy: false, searchError: null });
            })
            .catch((error) => {
              if (state.query !== text) return;
              setState({ searchResults: null, searchBusy: false, searchError: errorMessage(error) });
            });
        }, 200);
      }

      function setQuery(query) {
        const text = String(query || '');
        state = Object.assign({}, state, { query: text });
        emit();
        scheduleSearch(text);
      }

      function setTreeCollapsed(collapsed) {
        const next = collapsed === true;
        if (next === state.treeCollapsed) return;
        setState({ treeCollapsed: next });
        persistUi();
      }

      function setTreeWidth(width) {
        const numeric = Number(width);
        if (!Number.isFinite(numeric)) return;
        const next = Math.min(480, Math.max(200, Math.round(numeric)));
        if (next === state.treeWidth) return;
        setState({ treeWidth: next });
        persistUi();
      }

      function sanitizeLegacyName(input, fallback) {
        let title = String(input ?? '').trim();
        title = title.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '-');
        title = title.replace(/\s+/g, ' ').trim();
        title = title.replace(/^\.+/, '').trim();
        title = title.slice(0, 120).trim();
        return title === '' ? fallback : title;
      }

      async function migrateLegacy(raw) {
        if (safeStorageGet(MIGRATED_KEY) !== null) return false;
        const data = normalizeData(raw);
        if (data.folders.length === 0 && data.notes.length === 0) {
          safeStorageSet(MIGRATED_KEY, JSON.stringify({ at: Date.now(), count: 0 }));
          return false;
        }
        // Make migration idempotent: reuse folders/notes that already exist on
        // disk so a retry after a partial failure never duplicates them.
        const tree = await rpc.call('tree', {});
        const folderByParentName = new Map();
        for (const folder of Array.isArray(tree?.folders) ? tree.folders : []) {
          const parent = folder.path.includes('/') ? folder.path.slice(0, folder.path.lastIndexOf('/')) : '';
          const name = folder.path.slice(folder.path.lastIndexOf('/') + 1);
          folderByParentName.set(parent + '\u0000' + name.toLowerCase(), folder.path);
        }
        const noteByFolderTitle = new Map();
        for (const note of Array.isArray(tree?.notes) ? tree.notes : []) {
          noteByFolderTitle.set((note.folder ?? '') + '\u0000' + note.title.toLowerCase(), note.path);
        }
        const pathByFolder = new Map([[null, '']]);
        const pending = data.folders.filter((folder) => folder.parentId === null);
        const remaining = new Map(data.folders.map((folder) => [folder.id, folder]));
        while (pending.length > 0) {
          const folder = pending.shift();
          remaining.delete(folder.id);
          const parentPath = pathByFolder.get(folder.parentId) ?? '';
          const name = sanitizeLegacyName(folder.name, t('untitledFolder'));
          const existing = folderByParentName.get(parentPath + '\u0000' + name.toLowerCase());
          if (existing !== undefined) {
            pathByFolder.set(folder.id, existing);
          } else {
            const result = await rpc.call('folder.create', {
              parent: parentPath === '' ? null : parentPath,
              name: folder.name,
            });
            pathByFolder.set(folder.id, result.path);
            folderByParentName.set(result.path.slice(0, result.path.lastIndexOf('/')) + '\u0000' + result.path.slice(result.path.lastIndexOf('/') + 1).toLowerCase(), result.path);
          }
          for (const candidate of data.folders) {
            if (candidate.parentId === folder.id && remaining.has(candidate.id)) pending.push(candidate);
          }
        }
        for (const note of data.notes) {
          const folderPath = note.folderId === null ? '' : pathByFolder.get(note.folderId) ?? '';
          const title = sanitizeLegacyName(note.title || '', t('untitledNote'));
          const existingNote = noteByFolderTitle.get(folderPath + '\u0000' + title.toLowerCase());
          if (existingNote !== undefined) continue;
          const created = await rpc.call('note.create', {
            folder: folderPath === '' ? null : folderPath,
            title: note.title || t('untitledNote'),
          });
          noteByFolderTitle.set(folderPath + '\u0000' + created.path.slice(created.path.lastIndexOf('/') + 1).replace(/\.md$/i, '').toLowerCase(), created.path);
          if (note.content !== '') {
            await rpc.call('note.write', { path: created.path, content: note.content, baseVersion: created.version });
          }
        }
        safeStorageSet(MIGRATED_KEY, JSON.stringify({ at: Date.now(), count: data.notes.length }));
        return true;
      }

      async function ensureSeed(seed) {
        if (seed === null || state.notes.length > 0) return;
        const created = await rpc.call('note.create', { folder: null, title: seed.noteTitle });
        await rpc.call('note.write', { path: created.path, content: seed.content, baseVersion: created.version });
        await refreshTree();
        const note = state.notes.find((candidate) => candidate.path === created.path);
        if (note !== null) {
          setState({ activeNoteId: note.id, activeFolderId: null });
          await loadNote(note.id);
        }
        persistUi();
      }

      async function init(seed) {
        if (initialized) return;
        if (seed !== undefined && seed !== null) initialSeed = seed;
        initialized = true;
        loadUi();
        try {
          setState({ loading: true, storageError: null });
          const legacy = readLegacyData();
          if (legacy !== null) await migrateLegacy(legacy);
          try {
            const settings = await rpc.call('settings.read', {});
            setState({ notesSettings: normalizeNotesSettings(settings?.notes) });
            if (settings?.sync?.provider && settings.sync.provider !== 'off') {
              try {
                await rpc.call('sync.now', { direction: 'pull' }, 60000);
              } catch (syncFailure) {
                setState({ syncError: errorMessage(syncFailure) });
              }
            }
          } catch (settingsFailure) {
            /* Storage can still work without settings. */
          }
          await refreshTree({ selectActive: true });
          if (legacy === null) await ensureSeed(seed);
          setState({ loading: false });
          startPolling();
          if (state.activeNoteId !== null) {
            const active = noteById(state.activeNoteId);
            if (active !== null && active.content === undefined) await loadNote(state.activeNoteId);
          }
        } catch (error) {
          setState({ loading: false, storageError: errorMessage(error) });
        }
      }

      async function applyAiContent(noteId, content) {
        const note = noteById(noteId);
        if (note === null) throw new Error('Note is not loaded');
        if (saveTimer !== null) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        try {
          const result = await rpc.call('note.write', { path: noteId, content, baseVersion: note.version });
          setState({
            notes: state.notes.map((candidate) =>
              candidate.id === noteId
                ? Object.assign({}, candidate, {
                    content,
                    version: result.version,
                    updatedAt: result.updatedAt,
                    bytes: new TextEncoder().encode(content).length,
                    revision: (candidate.revision || 0) + 1,
                  })
                : candidate,
            ),
            dirty: false,
            saving: false,
            saveError: null,
            savedAt: Date.now(),
            conflict: null,
          });
          return true;
        } catch (error) {
          if (error?.code === 'notebook/conflict') {
            setState({
              saving: false,
              dirty: true,
              saveError: 'conflict',
              conflict: {
                noteId,
                diskContent: typeof error?.details?.content === 'string' ? error.details.content : note.content,
                diskVersion: typeof error?.details?.version === 'string' ? error.details.version : note.version,
              },
            });
          }
          throw error;
        }
      }

      async function retryInit() {
        initialized = false;
        await init(initialSeed);
      }

      function startPolling() {
        if (pollTimer !== null) return;
        const tick = async () => {
          if (disposed || pollBusy) return;
          if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
          pollBusy = true;
          try {
            const before = state.notes
              .map((note) => `${note.path}:${note.updatedAt}:${note.bytes}`)
              .sort()
              .join('|');
            await refreshTree({ selectActive: true });
            const after = state.notes
              .map((note) => `${note.path}:${note.updatedAt}:${note.bytes}`)
              .sort()
              .join('|');
            if (before !== after && state.activeNoteId !== null && !state.dirty) {
              await loadNote(state.activeNoteId);
            }
          } catch (error) {
            if (error?.code === 'notebook/storage-unavailable') {
              setState({ storageError: errorMessage(error) });
            }
          } finally {
            pollBusy = false;
          }
        };
        pollTimer = setInterval(() => {
          void tick();
        }, 2000);
      }

      function dispose() {
        if (disposed) return;
        const pendingNoteId = state.activeNoteId;
        if (saveTimer !== null) clearTimeout(saveTimer);
        if (uiTimer !== null) clearTimeout(uiTimer);
        if (pollTimer !== null) clearInterval(pollTimer);
        if (searchTimer !== null) clearTimeout(searchTimer);
        persistUi();
        if (pendingNoteId !== null) void saveNote(pendingNoteId);
        disposed = true;
      }

      return {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        setSeedText: (text) => {
          seedText = text;
        },
        init,
        retryInit,
        selectNote,
        selectFolder,
        toggleFolder,
        createFolder,
        renameFolder,
        deleteFolder,
        createNote,
        renameNote,
        updateNoteContent,
        deleteNote,
        moveNote,
        setQuery,
        setTreeCollapsed,
        setTreeWidth,
        flush,
        reloadActiveNote: () => (state.activeNoteId === null ? Promise.resolve() : loadNote(state.activeNoteId)),
        resolveConflictKeepLocal,
        resolveConflictUseDisk,
        readSettings: () => rpc.call('settings.read', {}),
        writeSettings: (payload) => rpc.call('settings.write', payload),
        testProvider: (provider) => rpc.call('settings.test', { provider }),
        syncStatus: () => rpc.call('sync.status', {}),
        syncNow: (direction) => rpc.call('sync.now', { direction: direction || 'both' }, 120000),
        indexStatus: () => rpc.call('index.status', {}),
        indexRebuild: () => rpc.call('index.rebuild', {}),
        editorStatus: () => rpc.call('editor.status', {}),
        checkEditorUpdate: () => rpc.call('editor.checkUpdate', {}),
        startEditorUpdate: () => rpc.call('editor.startUpdate', {}, 90000),
        editorUpdateStatus: () => rpc.call('editor.updateStatus', {}, 30000),
        downloadNote: (path) => rpc.call('note.download', { path }),
        revealDownload: () => rpc.call('note.revealDownload', {}),
        aiInfo: () => rpc.call('ai.info', {}),
        aiCatalog: () => rpc.call('ai.catalog', {}),
        aiOptimize: (path, action) => rpc.call('ai.optimize', { path, action }, 180000),
        aiOrganize: () => rpc.call('ai.organize', {}, 180000),
        aiApplyOrganize: (actions) => rpc.call('ai.applyOrganize', { actions }, 120000),
        applyAiContent,
        refreshTree: () => refreshTree({ selectActive: true }),
        validateDir: (dir) => rpc.call('dir.validate', { dir }),
        pickDirectory: async () => {
          try {
            const workspace = ctx.get('uiWorkspace');
            if (workspace && typeof workspace.pickDirectory === 'function') {
              const picked = await workspace.pickDirectory();
              if (typeof picked === 'string' && picked !== '') return picked;
            }
          } catch (error) {
            /* fall through to the desktop bridge */
          }
          try {
            const bridge = typeof window === 'undefined' ? null : window.__DSH_DIRECTORY_PICKER__;
            if (bridge && typeof bridge.pick === 'function') {
              const picked = await bridge.pick();
              if (typeof picked === 'string' && picked !== '') return picked;
            }
          } catch (error) {
            /* no picker in this environment */
          }
          return null;
        },
        dispose,
      };
    }

    /* ------------------------------------------------------------------ */
    /* Icons and small controls                                            */
    /* ------------------------------------------------------------------ */

    const ICONS = {
      chevron: ['M9.5 6.5l5.5 5.5-5.5 5.5'],
      folder: ['M3.4 7.7a2 2 0 0 1 2-2h3.4l1.9 2.1h8a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2z'],
      note: [
        'M6.6 3.9h7l4.2 4.2v11.5a1 1 0 0 1-1 1H6.6a1 1 0 0 1-1-1V4.9a1 1 0 0 1 1-1z',
        'M13.4 4v4.3h4.3',
        'M8.4 12h6.9',
        'M8.4 15.3h6.9',
        'M8.4 18.3h4.4',
      ],
      plus: ['M12 5.5v13', 'M5.5 12h13'],
      close: ['M6.6 6.6l10.8 10.8', 'M17.4 6.6L6.6 17.4'],
      trash: ['M4.8 7h14.4', 'M9.5 7V4.9h5V7', 'M6.7 7l1 12.4h8.6l1-12.4', 'M10.4 10.7v5.9', 'M13.6 10.7v5.9'],
      search: ['M10.8 4.9a6 6 0 1 1 0 12 6 6 0 0 1 0-12z', 'M15.8 15.8l4.2 4.2'],
      pencil: ['M4.2 19.8h4L20 8.2l-4-4L4.2 16z', 'M13.6 5.6l4 4'],
      download: ['M12 4.2v9.9', 'M8.2 10.5l3.8 3.8 3.8-3.8', 'M5 19.3h14'],
      copy: [
        'M8.6 8.4h9.9a1 1 0 0 1 1 1v9.9a1 1 0 0 1-1 1H8.6a1 1 0 0 1-1-1V9.4a1 1 0 0 1 1-1z',
        'M5.6 15.4h-.9a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1h9.9a1 1 0 0 1 1 1v.9',
      ],
      cut: [
        'M6.3 8.9a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z',
        'M6.3 20.7a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z',
        'M8.7 6.8l10.5 12.5',
        'M8.7 17.2L19.2 4.7',
      ],
      paste: [
        'M8.8 5.4h-2a1 1 0 0 0-1 1v12.4a1 1 0 0 0 1 1h10.4a1 1 0 0 0 1-1V6.4a1 1 0 0 0-1-1h-2',
        'M9 4.2h6v3H9z',
        'M9.5 11.5h5',
        'M9.5 15.2h5',
      ],
      edit: ['M4.6 19.4h14.8'],
      split: ['M4.2 5.6h15.6v12.8H4.2z', 'M12 5.6v12.8'],
      eye: [
        'M2.9 12S6.3 6 12 6s9.1 6 9.1 6-3.4 6-9.1 6-9.1-6-9.1-6z',
        'M12 9.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2z',
      ],
      bold: ['M7.2 5.2h5.2a3.3 3.3 0 0 1 0 6.6H7.2z', 'M7.2 11.8h6a3.5 3.5 0 0 1 0 7H7.2z'],
      italic: ['M10.4 5.2h6.4', 'M7.2 18.8h6.4', 'M14 5.2l-4 13.6'],
      strike: [
        'M5.2 12h13.6',
        'M8.4 8.6a3.6 3.6 0 0 1 6.6 1.5c0 1.6-1.3 2.4-2.9 2.4',
        'M15.6 15.4a3.6 3.6 0 0 1-6.6-1.5',
      ],
      quote: ['M5.2 6.4v11.2', 'M9.2 8.4h9.6', 'M9.2 12h9.6', 'M9.2 15.6h6.6'],
      ul: ['M9.2 6.6h10.4', 'M9.2 12h10.4', 'M9.2 17.4h10.4', 'M4.6 6.6h.01', 'M4.6 12h.01', 'M4.6 17.4h.01'],
      task: ['M4 5.8h16v12.4H4z', 'M7.4 12l2.9 2.9 5.9-6.4'],
      code: ['M9 7.6l-4.4 4.4L9 16.4', 'M15 7.6l4.4 4.4-4.4 4.4'],
      codeblock: ['M4 5.8h16v12.4H4z', 'M10 10.2l-2.2 1.8 2.2 1.8', 'M14 10.2l2.2 1.8-2.2 1.8'],
      link: [
        'M10.4 13.6a3.6 3.6 0 0 0 5.1 0l2.8-2.8a3.6 3.6 0 0 0-5.1-5.1l-1 1',
        'M13.6 10.4a3.6 3.6 0 0 0-5.1 0l-2.8 2.8a3.6 3.6 0 0 0 5.1 5.1l1-1',
      ],
      image: [
        'M4 5.8h16v12.4H4z',
        'M7.6 9.2a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z',
        'M4.4 17.2l4.5-4.5 3.4 3.4 2.9-2.9 4.4 4.4',
      ],
      table: ['M4 5.8h16v12.4H4z', 'M4 10.2h16', 'M4 14.6h16', 'M10 5.8v12.4'],
      hr: ['M4.6 12h14.8'],
      underline: ['M7 5v5a5 5 0 0 0 10 0V5', 'M5.5 19.5h13'],
      fullscreen: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
      settings: [
        'M12 8.4a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z',
        'M19.4 13.5a7.8 7.8 0 0 0 0-3l1.7-1.3-1.9-3.3-2 .8a7.8 7.8 0 0 0-2.6-1.5L14.3 3h-3.9l-.3 2.2a7.8 7.8 0 0 0-2.6 1.5l-2-.8-1.9 3.3 1.7 1.3a7.8 7.8 0 0 0 0 3l-1.7 1.3 1.9 3.3 2-.8a7.8 7.8 0 0 0 2.6 1.5l.3 2.2h3.9l.3-2.2a7.8 7.8 0 0 0 2.6-1.5l2 .8 1.9-3.3z',
      ],
      fullscreenExit: ['M9 4v5H4', 'M15 4v5h5', 'M9 20v-5H4', 'M15 20v-5h5'],
      panelLeftClose: ['M4.2 5.4h15.6v13.2H4.2z', 'M9.4 5.4v13.2', 'M15.4 9.6l-2.5 2.4 2.5 2.4'],
      panelLeftOpen: ['M4.2 5.4h15.6v13.2H4.2z', 'M9.4 5.4v13.2', 'M13.2 9.6l2.5 2.4-2.5 2.4'],
      undo: ['M8.2 6.8L4.2 10.8l4 4', 'M4.2 10.8h9.2a5 5 0 0 1 0 10h-2.6'],
      redo: ['M15.8 6.8l4 4-4 4', 'M19.8 10.8h-9.2a5 5 0 0 0 0 10h2.6'],
      more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
      chevronDown: ['M6 9l6 6 6-6'],
      highlight: ['M14.5 4.5l5 5-8.5 8.5H6v-5z', 'M12.5 6.5l5 5', 'M4 20h16'],
      textColor: ['M7 17l5-11 5 11', 'M9 13h6', 'M4 20h16'],
      alignLeft: ['M4 6h16', 'M4 10h10', 'M4 14h16', 'M4 18h10'],
      alignCenter: ['M4 6h16', 'M7 10h10', 'M4 14h16', 'M7 18h10'],
      alignRight: ['M4 6h16', 'M10 10h10', 'M4 14h16', 'M10 18h10'],
      alignJustify: ['M4 6h16', 'M4 10h16', 'M4 14h16', 'M4 18h16'],
      clearFormat: ['M6 5h12', 'M12 5v14', 'M8 19h8', 'M4 4l16 16'],
      sparkles: [
        'M11 4l1.6 4.4L17 10l-4.4 1.6L11 16l-1.6-4.4L5 10l4.4-1.6z',
        'M18 15l.9 2.1 2.1.9-2.1.9L18 21l-.9-2.1-2.1-.9 2.1-.9z',
        'M5 17l.7 1.6L7.3 19.3l-1.6.7L5 21.6l-.7-1.6L2.7 19.3l1.6-.7z',
      ],
      organize: [
        'M3.5 7.5a2 2 0 0 1 2-2h3.4l1.9 2.1h7.7a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z',
        'M12 11.2l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z',
      ],
      lock: ['M7.2 10.8V8a4.8 4.8 0 0 1 9.6 0v2.8', 'M5.6 10.8h12.8v8.6H5.6z', 'M12 14.2v2.4'],
      check: ['M5 12.5l4.2 4.2L19 7'],
    };

    function Icon({ name, size, className }) {
      const paths = ICONS[name] || [];
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          className,
          'aria-hidden': 'true',
          focusable: 'false',
        },
        paths.map((path) =>
          h('path', {
            key: path,
            d: path,
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        ),
      );
    }

    /**
     * Host-styled tooltip: the toolbar scrolls and the sidebar clips, so the
     * tooltip is portalled to the body and positioned from the button rect.
     * Shows after a short delay on hover or keyboard focus, and hides on scroll,
     * Escape, blur or click.
     */
    function TipButton(props) {
      const { label, className, onClick, disabled, onMouseDown, pressed, children } = props;
      const buttonRef = React.useRef(null);
      const timerRef = React.useRef(null);
      const [tip, setTip] = React.useState(null);

      const hide = React.useCallback(() => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        setTip(null);
      }, []);

      const show = React.useCallback(() => {
        if (disabled === true) return;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          const node = buttonRef.current;
          if (node === null) return;
          const rect = node.getBoundingClientRect();
          const left = Math.min(Math.max(rect.left + rect.width / 2, 72), window.innerWidth - 72);
          const below = rect.bottom + 6;
          const top = below + 28 > window.innerHeight ? Math.max(8, rect.top - 28) : below;
          setTip({ left, top });
        }, 450);
      }, [disabled]);

      React.useEffect(() => {
        if (tip === null) return undefined;
        window.addEventListener('scroll', hide, true);
        window.addEventListener('resize', hide);
        return () => {
          window.removeEventListener('scroll', hide, true);
          window.removeEventListener('resize', hide);
        };
      }, [tip, hide]);

      React.useEffect(
        () => () => {
          if (timerRef.current !== null) clearTimeout(timerRef.current);
        },
        [],
      );

      return h(
        React.Fragment,
        null,
        h(
          'button',
          {
            ref: buttonRef,
            type: 'button',
            className,
            disabled,
            'aria-label': label,
            'aria-pressed': pressed === undefined ? undefined : pressed,
            onMouseDown,
            onClick: (event) => {
              hide();
              if (onClick) onClick(event);
            },
            onMouseEnter: show,
            onMouseLeave: hide,
            onFocus: show,
            onBlur: hide,
            onKeyDown: (event) => {
              if (event.key === 'Escape') hide();
            },
          },
          children,
        ),
        tip === null || typeof document === 'undefined'
          ? null
          : createPortal(
              h(
                'div',
                {
                  className: 'dsh-nb-tooltip',
                  role: 'tooltip',
                  style: {
                    left: tip.left + 'px',
                    top: tip.top + 'px',
                  },
                },
                label,
              ),
              document.body,
            ),
      );
    }

    function IconButton({ label, onClick, disabled, className, icon, size, children }) {
      return h(
        TipButton,
        {
          label,
          className: 'dsh-nb-iconBtn' + (className ? ' ' + className : ''),
          onClick,
          disabled,
        },
        icon ? h(Icon, { name: icon, size: size || 16 }) : children,
      );
    }

    function TextButton({ label, onClick, variant, disabled, children }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'dsh-nb-btn' + (variant ? ' dsh-nb-btn-' + variant : ''),
          onClick,
          disabled,
        },
        children || label,
      );
    }

    function ConfirmDialog({ title, body, confirmLabel, cancelLabel, onConfirm, onCancel }) {
      const cancelRef = React.useRef(null);
      const confirmRef = React.useRef(null);
      const titleIdRef = React.useRef('dsh-nb-dialog-title-' + Math.random().toString(36).slice(2, 8));
      React.useEffect(() => {
        const previous = document.activeElement;
        const node = cancelRef.current;
        if (node !== null) node.focus();
        return () => {
          if (previous !== null && typeof previous.focus === 'function' && document.contains(previous)) {
            previous.focus();
          }
        };
      }, []);
      const handleKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
          return;
        }
        if (event.key !== 'Tab') return;
        const first = cancelRef.current;
        const last = confirmRef.current;
        if (first === null || last === null) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      };
      return h(
        'div',
        {
          className: 'dsh-nb-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onCancel();
          },
        },
        h(
          'div',
          {
            className: 'dsh-nb-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': titleIdRef.current,
            onKeyDown: handleKeyDown,
          },
          h('h2', { className: 'dsh-nb-dialogTitle', id: titleIdRef.current }, title),
          h('p', { className: 'dsh-nb-dialogBody' }, body),
          h(
            'div',
            { className: 'dsh-nb-dialogActions' },
            h(
              'button',
              {
                type: 'button',
                ref: cancelRef,
                className: 'dsh-nb-btn',
                onClick: onCancel,
              },
              cancelLabel,
            ),
            h(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                className: 'dsh-nb-btn dsh-nb-btn-danger',
                onClick: onConfirm,
              },
              confirmLabel,
            ),
          ),
        ),
      );
    }

    function RenameInput({ initial, label, onCommit, onCancel }) {
      const [value, setValue] = React.useState(initial);
      const inputRef = React.useRef(null);
      const cancelledRef = React.useRef(false);
      React.useEffect(() => {
        const node = inputRef.current;
        if (node !== null) {
          node.focus();
          node.select();
        }
      }, []);
      const commit = () => {
        if (cancelledRef.current) return;
        const trimmed = value.trim();
        if (trimmed === '' || trimmed === initial) onCancel();
        else onCommit(trimmed);
      };
      return h('input', {
        ref: inputRef,
        type: 'text',
        className: 'dsh-nb-renameInput',
        value,
        'aria-label': label,
        spellCheck: false,
        onClick: (event) => event.stopPropagation(),
        onChange: (event) => setValue(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            cancelledRef.current = true;
            onCancel();
          }
        },
      });
    }

    /* ------------------------------------------------------------------ */
    /* Folder tree                                                         */
    /* ------------------------------------------------------------------ */

    function compareNames(a, b) {
      return a.name.localeCompare(b.name);
    }

    function notesInFolder(state, folderId) {
      const notes = state.notes.filter((note) => note.folderId === folderId);
      const sort = state.notesSettings?.sort || 'updated-desc';
      if (sort === 'title-asc') return notes.sort((a, b) => a.title.localeCompare(b.title));
      if (sort === 'title-desc') return notes.sort((a, b) => b.title.localeCompare(a.title));
      if (sort === 'updated-asc') return notes.sort((a, b) => a.updatedAt - b.updatedAt);
      return notes.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function folderPath(state, folderId) {
      const byId = new Map(state.folders.map((folder) => [folder.id, folder]));
      const parts = [];
      let cursor = folderId;
      let guard = 0;
      while (cursor !== null && byId.has(cursor) && guard < 200) {
        const folder = byId.get(cursor);
        parts.unshift(folder.name);
        cursor = folder.parentId;
        guard += 1;
      }
      return parts.join(' / ');
    }

    function searchNotes(state, query) {
      const needle = query.trim().toLowerCase();
      if (needle === '') return [];
      return state.notes
        .filter(
          (note) =>
            note.title.toLowerCase().indexOf(needle) !== -1 || (note.content || '').toLowerCase().indexOf(needle) !== -1,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function NotebookTree(props) {
      const {
        state,
        t,
        renamingId,
        onCollapse,
        onSettings,
        onSelectNote,
        onSelectFolder,
        onToggleFolder,
        onNewNote,
        onNewFolder,
        onStartRename,
        onEndRename,
        onDeleteNote,
        onDeleteFolder,
        onMoveNote,
        onQuery,
      } = props;
      const [dropTarget, setDropTarget] = React.useState('__none__');
      const rootOpen = state.expanded.root !== false;
      const query = state.query;

      const isNoteDrag = (event) => {
        const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
        return types.indexOf('application/x-dsh-notebook-note') !== -1;
      };

      const dropProps = (targetId) => ({
        onDragOver: (event) => {
          if (!isNoteDrag(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          setDropTarget(targetId);
        },
        onDragLeave: (event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget((current) => (current === targetId ? '__none__' : current));
        },
        onDrop: (event) => {
          event.preventDefault();
          event.stopPropagation();
          setDropTarget('__none__');
          const noteId = event.dataTransfer ? event.dataTransfer.getData('text/plain') : '';
          if (noteId !== '' && state.notes.some((note) => note.id === noteId)) onMoveNote(noteId, targetId);
        },
      });

      const noteRow = (note, depth) => {
        const active = state.activeNoteId === note.id;
        const protectedNote = isProtectedPath(note.path);
        return h(
          'div',
          {
            key: note.id,
            role: 'treeitem',
            tabIndex: 0,
            'aria-selected': active,
            className: 'dsh-nb-row dsh-nb-noteRow' + (active ? ' isActive' : '') + (protectedNote ? ' isProtected' : ''),
            style: { paddingLeft: 6 + depth * 13 },
            title:
              (note.title === '' ? t('untitledNote') : note.title) +
              ' — ' +
              (protectedNote ? t('protectedFolderHint') : t('moveHint')),
            draggable: true,
            onClick: () => onSelectNote(note.id),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelectNote(note.id);
              }
            },
            onDragStart: (event) => {
              if (!event.dataTransfer) return;
              event.dataTransfer.setData('application/x-dsh-notebook-note', note.id);
              event.dataTransfer.setData('text/plain', note.id);
              event.dataTransfer.effectAllowed = 'move';
            },
          },
          h('span', { className: 'dsh-nb-noteGlyph' }, h(Icon, { name: 'note', size: 14 })),
          protectedNote ? h(Icon, { name: 'lock', size: 11, className: 'dsh-nb-lockGlyph' }) : null,
          h('span', { className: 'dsh-nb-rowLabel' }, note.title === '' ? t('untitledNote') : note.title),
          h(
            'span',
            { className: 'dsh-nb-rowActions' },
            h(IconButton, {
              label: t('deleteNote'),
              icon: 'trash',
              size: 14,
              onClick: (event) => {
                event.stopPropagation();
                onDeleteNote(note);
              },
            }),
          ),
        );
      };

      const folderRow = (folder, depth) => {
        const children = state.folders.filter((candidate) => candidate.parentId === folder.id).sort(compareNames);
        const notes = notesInFolder(state, folder.id);
        const protectedFolder = isProtectedPath(folder.path);
        const open = state.expanded[folder.id] !== false;
        const active = state.activeFolderId === folder.id && state.activeNoteId === null;
        const renaming = renamingId === folder.id;
        return h(
          'li',
          { key: folder.id, role: 'none', className: 'dsh-nb-treeItem' },
          h(
            'div',
            Object.assign(
              {
                role: 'treeitem',
                tabIndex: 0,
                'aria-expanded': open,
                'aria-selected': active,
                className:
                  'dsh-nb-row' +
                  (active ? ' isActive' : '') +
                  (dropTarget === folder.id ? ' isDrop' : '') +
                  (protectedFolder ? ' isProtected' : ''),
                style: { paddingLeft: 6 + depth * 13 },
                title: protectedFolder ? t('protectedFolderHint') : undefined,
                onClick: () => onSelectFolder(folder.id),
                onKeyDown: (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectFolder(folder.id);
                  } else if (event.key === 'ArrowRight' && !open) {
                    event.preventDefault();
                    onToggleFolder(folder.id);
                  } else if (event.key === 'ArrowLeft' && open) {
                    event.preventDefault();
                    onToggleFolder(folder.id);
                  }
                },
              },
              dropProps(folder.id),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-nb-chevron' + (open ? ' isOpen' : ''),
                tabIndex: -1,
                'aria-label': open ? t('collapse') : t('expand'),
                onClick: (event) => {
                  event.stopPropagation();
                  onToggleFolder(folder.id);
                },
              },
              h(Icon, { name: 'chevron', size: 13 }),
            ),
            h(Icon, { name: 'folder', size: 15, className: 'dsh-nb-folderGlyph' }),
            protectedFolder ? h(Icon, { name: 'lock', size: 11, className: 'dsh-nb-lockGlyph' }) : null,
            renaming
              ? h(RenameInput, {
                  initial: folder.name,
                  label: t('rename'),
                  onCommit: (value) => onEndRename(folder.id, value),
                  onCancel: () => onEndRename(folder.id, null),
                })
              : h('span', { className: 'dsh-nb-rowLabel' }, folder.name),
            h('span', { className: 'dsh-nb-rowMeta' }, notes.length === 0 ? '' : String(notes.length)),
            h(
              'span',
              { className: 'dsh-nb-rowActions' },
              h(IconButton, {
                label: t('addNoteHere'),
                icon: 'plus',
                size: 14,
                onClick: (event) => {
                  event.stopPropagation();
                  onNewNote(folder.id);
                },
              }),
              h(IconButton, {
                label: t('rename'),
                icon: 'pencil',
                size: 14,
                onClick: (event) => {
                  event.stopPropagation();
                  onStartRename(folder.id);
                },
              }),
              h(IconButton, {
                label: t('deleteFolder'),
                icon: 'trash',
                size: 14,
                onClick: (event) => {
                  event.stopPropagation();
                  onDeleteFolder(folder);
                },
              }),
            ),
          ),
          open
            ? h(
                'ul',
                { role: 'group', className: 'dsh-nb-treeGroup' },
                children.map((child) => folderRow(child, depth + 1)),
                notes.map((note) => h('li', { key: note.id, role: 'none' }, noteRow(note, depth + 1))),
              )
            : null,
        );
      };

      const results =
        query.trim() === ''
          ? null
          : state.searchQuery === query && state.searchResults !== null
            ? state.searchResults
            : searchNotes(state, query);
      const rootNotes = notesInFolder(state, null);

      const content =
        results !== null
          ? results.length === 0
            ? h(
                'div',
                { className: 'dsh-nb-treeEmpty' },
                h('p', null, t('searchNoResults', { query: query.trim() })),
                h('p', { className: 'dsh-nb-hint' }, t('searchHint')),
              )
            : h(
                'div',
                { className: 'dsh-nb-results', role: 'tree', 'aria-label': t('searchResults') },
                h('p', { className: 'dsh-nb-resultsHead' }, t('searchCount', { count: results.length })),
                results.map((note) =>
                  h(
                    'div',
                    {
                      key: note.id,
                      role: 'treeitem',
                      tabIndex: 0,
                      'aria-selected': state.activeNoteId === note.id,
                      className: 'dsh-nb-row dsh-nb-resultRow' + (state.activeNoteId === note.id ? ' isActive' : ''),
                      style: { paddingLeft: 8 },
                      onClick: () => onSelectNote(note.id),
                      onKeyDown: (event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelectNote(note.id);
                        }
                      },
                    },
                    h('span', { className: 'dsh-nb-noteGlyph' }, h(Icon, { name: 'note', size: 14 })),
                    h(
                      'span',
                      { className: 'dsh-nb-resultBody' },
                      h('span', { className: 'dsh-nb-rowLabel' }, note.title === '' ? t('untitledNote') : note.title),
                      h(
                        'span',
                        { className: 'dsh-nb-resultPath' },
                        note.folderId === null ? t('notebookRoot') : folderPath(state, note.folderId),
                      ),
                      note.snippet
                        ? h('span', { className: 'dsh-nb-resultSnippet' }, note.snippet)
                        : null,
                    ),
                  ),
                ),
              )
          : h(
              'ul',
              { role: 'tree', className: 'dsh-nb-treeList', 'aria-label': t('treeLabel') },
              h(
                'li',
                { role: 'none', className: 'dsh-nb-treeItem' },
                h(
                  'div',
                  Object.assign(
                    {
                      role: 'treeitem',
                      tabIndex: 0,
                      'aria-expanded': rootOpen,
                      'aria-selected': state.activeFolderId === null && state.activeNoteId === null,
                      className:
                        'dsh-nb-row dsh-nb-rootRow' +
                        (state.activeFolderId === null && state.activeNoteId === null ? ' isActive' : '') +
                        (dropTarget === null ? ' isDrop' : ''),
                      style: { paddingLeft: 6 },
                      onClick: () => onSelectFolder(null),
                      onKeyDown: (event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelectFolder(null);
                        } else if (event.key === 'ArrowRight' && !rootOpen) {
                          event.preventDefault();
                          onToggleFolder('root');
                        } else if (event.key === 'ArrowLeft' && rootOpen) {
                          event.preventDefault();
                          onToggleFolder('root');
                        }
                      },
                    },
                    dropProps(null),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-nb-chevron' + (rootOpen ? ' isOpen' : ''),
                      tabIndex: -1,
                      'aria-label': rootOpen ? t('collapse') : t('expand'),
                      onClick: (event) => {
                        event.stopPropagation();
                        onToggleFolder('root');
                      },
                    },
                    h(Icon, { name: 'chevron', size: 13 }),
                  ),
                  h(Icon, { name: 'folder', size: 15, className: 'dsh-nb-folderGlyph' }),
                  h('span', { className: 'dsh-nb-rowLabel' }, t('notebookRoot')),
                  h('span', { className: 'dsh-nb-rowMeta' }, state.notes.length === 0 ? '' : String(state.notes.length)),
                  h(
                    'span',
                    { className: 'dsh-nb-rowActions' },
                    h(IconButton, {
                      label: t('addNoteHere'),
                      icon: 'plus',
                      size: 14,
                      onClick: (event) => {
                        event.stopPropagation();
                        onNewNote(null);
                      },
                    }),
                    h(IconButton, {
                      label: t('newFolder'),
                      icon: 'folder',
                      size: 14,
                      onClick: (event) => {
                        event.stopPropagation();
                        onNewFolder(state.activeFolderId);
                      },
                    }),
                  ),
                ),
                rootOpen
                  ? h(
                      'ul',
                      { role: 'group', className: 'dsh-nb-treeGroup' },
                      state.folders
                        .filter((folder) => folder.parentId === null)
                        .sort(compareNames)
                        .map((folder) => folderRow(folder, 1)),
                      rootNotes.map((note) => h('li', { key: note.id, role: 'none' }, noteRow(note, 1))),
                    )
                  : null,
              ),
            );

      return h(
        'aside',
        { className: 'dsh-nb-tree', 'aria-label': t('treeLabel') },
        h(
          'div',
          { className: 'dsh-nb-treeHead' },
          h(
            'div',
            { className: 'dsh-nb-treeTitleRow' },
            h('h1', { className: 'dsh-nb-treeTitle' }, t('title')),
            h(
              'div',
              { className: 'dsh-nb-treeActions' },
              onCollapse
                ? h(IconButton, {
                    label: t('hideTree'),
                    icon: 'panelLeftClose',
                    size: 16,
                    onClick: onCollapse,
                  })
                : null,
              h(IconButton, {
                label: t('newNote'),
                icon: 'plus',
                size: 16,
                onClick: () => onNewNote(state.activeFolderId),
              }),
              h(IconButton, {
                label: t('newFolder'),
                icon: 'folder',
                size: 16,
                onClick: () => onNewFolder(state.activeFolderId),
              }),
              h(IconButton, {
                label: t('settingsOpen'),
                icon: 'settings',
                size: 16,
                onClick: onSettings,
              }),
            ),
          ),
          h(
            'div',
            { className: 'dsh-nb-search' },
            h(Icon, { name: 'search', size: 14, className: 'dsh-nb-searchIcon' }),
            h('input', {
              type: 'text',
              className: 'dsh-nb-searchInput',
              value: query,
              placeholder: t('searchPlaceholder'),
              'aria-label': t('searchPlaceholder'),
              spellCheck: false,
              onChange: (event) => onQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  onQuery('');
                }
              },
            }),
            query === ''
              ? null
              : h(IconButton, {
                  label: t('clearSearch'),
                  icon: 'close',
                  size: 13,
                  className: 'dsh-nb-searchClear',
                  onClick: () => onQuery(''),
                }),
          ),
        ),
        h('div', { className: 'dsh-nb-treeScroll' }, content),
        h(
          'div',
          { className: 'dsh-nb-treeFoot' },
          h('span', null, t('noteCount', { count: state.notes.length })),
          h('span', null, t('folderCount', { count: state.folders.length })),
        ),
      );
    }

    function saveStateLabel(state, t) {
      if (state.saveError !== null) return t('saveFailed');
      if (state.dirty) return t('saving');
      if (state.savedAt === null) return '';
      return t('savedAt', { time: formatClock(state.savedAt) });
    }

    /* ------------------------------------------------------------------ */
    /* Note editor                                                         */
    /* ------------------------------------------------------------------ */

    function excerpt(content) {
      const line = String(content || '')
        .replace(/\r/g, '')
        .split('\n')
        .find((candidate) => candidate.trim() !== '');
      if (line === undefined) return '';
      return line
        .replace(/^#{1,6}\s+/, '')
        .replace(/[*_`>~]/g, '')
        .trim()
        .slice(0, 90);
    }

    /**
     * Plain-text pastes from another document are usually Markdown. Only take
     * over when the clipboard has no HTML flavour (rich pastes keep their
     * formatting) and the text looks like a Markdown block or has inline syntax.
     */
    function looksLikeMarkdown(text) {
      if (typeof text !== 'string' || text.trim() === '') return false;
      if (text.includes('\n')) return true;
      return (
        /^\s*(#{1,6}\s|>\s|[-*+]\s|\d{1,9}[.)]\s|```|\|)/m.test(text) ||
        /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|~~[^~]+~~)/.test(text)
      );
    }

    /**
     * Heuristic for pasted text that is source code (YAML/JSON/etc.) rather
     * than prose Markdown. Multi-line, code-dominant blobs are wrapped in a
     * fenced code block so `#` comments, `- ` bullets and `${{ }}` do not get
     * parsed as headings, lists and inline markup.
     */
    function looksLikeCode(text) {
      if (typeof text !== 'string' || text.trim() === '') return false;
      const lines = text.split('\n').filter((line) => line.trim() !== '');
      if (lines.length < 2) return false;
      let code = 0;
      let prose = 0;
      let sawBlockScalar = false;
      for (const raw of lines) {
        const line = raw.trim();
        if (/^[-\w."'<>/]+\s*:\s*\|$/.test(line)) { sawBlockScalar = true; code += 4; } // YAML `key: |`
        else if (/^[-\w."'<>/]+\s*:\s*$/.test(line)) code += 2;                          // YAML `key:`
        else if (/^[-\w."'<>/]+\s*:\s+/.test(line)) code += 2;                           // YAML `key: value`
        if (/^[{}[\]]/.test(line)) code += 1;                                              // JSON braces/brackets
        if (/[;{}]$/.test(line)) code += 1;                                                 // statement/brace at EOL
        if (/\$\{\{/.test(line) || /^\s*-\s+uses?\s*:/.test(line)) code += 3;          // GH Actions expressions / step list
        if (/^(import|export|from|const|let|var|function|def|class|return|if|for|while|switch|case|public|private|static|package|require|use)\b/.test(line)) code += 2;
        if (/^#{1,6}\s+\w/.test(line)) prose += 2;                                        // Markdown heading
        if (/^\d{1,9}[.)]\s+/.test(line)) prose += 1;                                      // ordered list
      }
      if (sawBlockScalar) code += 6;                                                         // block scalar is strong YAML
      return code > prose;
    }

    /** Best-effort language hint for the pasted code fence. */
    function guessCodeLanguage(text) {
      const first = text.split('\n').find((line) => line.trim() !== '') || '';
      if (/^---\s*$/.test(first) || /^[-\w."'<>/]+\s*:\s/.test(first)) return 'yaml';
      if (first.startsWith('{') || first.startsWith('[')) return 'json';
      if (/^\s*(import|export|from)\b/.test(first)) return 'ts';
      if (/^\s*(const|let|var|function|class)\b/.test(first) || /=>/.test(first)) return 'js';
      if (/^\s*(def|class)\b/.test(first) || /^import\s+\w+\s*$/.test(first)) return 'python';
      if (/^\s*(package|use|require)\b/.test(first)) return 'sh';
      return '';
    }

    function EditorTool(props) {
      const { label, icon, glyph, active, disabled, onClick } = props;
      return h(
        TipButton,
        {
          label,
          className: 'dsh-nb-tool' + (active === true ? ' isOn' : ''),
          disabled,
          pressed: active,
          onMouseDown: (event) => event.preventDefault(),
          onClick,
        },
        glyph ? h('span', { className: 'dsh-nb-toolGlyph' }, glyph) : h(Icon, { name: icon, size: 16 }),
      );
    }

    function EditorDialog({ t, kind, initialUrl, initialText, onCancel, onConfirm }) {
      const [url, setUrl] = React.useState(initialUrl || 'https://');
      const [text, setText] = React.useState(initialText || '');
      const urlRef = React.useRef(null);
      const title = kind === 'link' ? t('linkDialogTitle') : t('imageDialogTitle');

      React.useEffect(() => {
        const node = urlRef.current;
        if (node !== null) {
          node.focus();
          node.select();
        }
      }, []);

      const submit = () => {
        const trimmed = url.trim();
        if (trimmed === '') return;
        onConfirm({ url: trimmed, text: text.trim() });
      };

      return h(
        'div',
        {
          className: 'dsh-nb-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onCancel();
          },
        },
        h(
          'div',
          {
            className: 'dsh-nb-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': title,
            onKeyDown: (event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onCancel();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            },
          },
          h('h2', { className: 'dsh-nb-dialogTitle' }, title),
          h(
            'label',
            { className: 'dsh-nb-field' },
            t('urlLabel'),
            h('input', {
              ref: urlRef,
              type: 'url',
              className: 'dsh-nb-fieldInput',
              value: url,
              spellCheck: false,
              onChange: (event) => setUrl(event.target.value),
            }),
          ),
          h(
            'label',
            { className: 'dsh-nb-field' },
            kind === 'link' ? t('linkTextLabel') : t('altLabel'),
            h('input', {
              type: 'text',
              className: 'dsh-nb-fieldInput',
              value: text,
              spellCheck: false,
              placeholder: t('optional'),
              onChange: (event) => setText(event.target.value),
            }),
          ),
          h(
            'div',
            { className: 'dsh-nb-dialogActions' },
            h('button', { type: 'button', className: 'dsh-nb-btn', onClick: onCancel }, t('cancel')),
            h('button', { type: 'button', className: 'dsh-nb-btn dsh-nb-btn-primary', onClick: submit }, t('insert')),
          ),
        ),
      );
    }

    const TEXT_COLORS = [
      ['#dc2626', 'Red'],
      ['#ea580c', 'Orange'],
      ['#ca8a04', 'Amber'],
      ['#16a34a', 'Green'],
      ['#0891b2', 'Cyan'],
      ['#2563eb', 'Blue'],
      ['#7c3aed', 'Purple'],
      ['#db2777', 'Pink'],
      ['#64748b', 'Gray'],
    ];

    /**
     * Portalled popup menu for the editor toolbar (More) and the table
     * context menu. Closes on outside click, Escape, scroll or resize and
     * restores focus to the owner control.
     */
    function EditorMenu({ label, style, owner, onClose, children }) {
      const menuRef = React.useRef(null);
      React.useEffect(() => {
        const node = menuRef.current;
        const previous = document.activeElement;
        if (node !== null) {
          const first = node.querySelector('button:not([disabled])');
          if (first !== null) first.focus({ preventScroll: true });
        }
        const closeIfOutside = (event) => {
          const target = event.target;
          if (!(target instanceof Node)) return;
          if (node !== null && node.contains(target)) return;
          if (owner && target instanceof Element && target.closest(`[data-menu-owner="${owner}"]`) !== null) return;
          onClose();
        };
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        };
        document.addEventListener('mousedown', closeIfOutside, true);
        document.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('resize', onClose);
        window.addEventListener('scroll', onClose, true);
        return () => {
          document.removeEventListener('mousedown', closeIfOutside, true);
          document.removeEventListener('keydown', onKeyDown, true);
          window.removeEventListener('resize', onClose);
          window.removeEventListener('scroll', onClose, true);
          const current = document.activeElement;
          if (
            previous !== null &&
            typeof previous.focus === 'function' &&
            document.contains(previous) &&
            current !== null &&
            node !== null &&
            node.contains(current)
          ) {
            previous.focus({ preventScroll: true });
          }
        };
      }, [onClose, owner]);
      return createPortal(
        h('div', { ref: menuRef, className: 'dsh-nb-menu', role: 'menu', 'aria-label': label, style }, children),
        document.body,
      );
    }

    function EditorMenuItem({ icon, glyph, label, active, disabled, shortcut, onClick }) {
      return h(
        'button',
        {
          type: 'button',
          role: active === undefined ? 'menuitem' : 'menuitemcheckbox',
          'aria-checked': active === undefined ? undefined : active === true,
          className: 'dsh-nb-menuItem' + (active === true ? ' isOn' : ''),
          disabled,
          onClick,
        },
        glyph !== undefined
          ? h('span', { className: 'dsh-nb-menuGlyph', 'aria-hidden': 'true' }, glyph)
          : icon !== undefined
            ? h(Icon, { name: icon, size: 15 })
            : null,
        h('span', { className: 'dsh-nb-menuLabelText' }, label),
        active !== true && shortcut !== undefined ? h('span', { className: 'dsh-nb-menuShortcut', 'aria-hidden': 'true' }, shortcut) : null,
        active === true ? h(Icon, { name: 'check', size: 14, className: 'dsh-nb-menuCheck' }) : null,
      );
    }

    /** Line-based diff (LCS) used by the AI note-optimisation preview. */
    function diffLines(before, after) {
      const a = String(before ?? '').replace(/\r\n/g, '\n').split('\n');
      const b = String(after ?? '').replace(/\r\n/g, '\n').split('\n');
      let start = 0;
      while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
      let endA = a.length;
      let endB = b.length;
      while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA -= 1;
        endB -= 1;
      }
      const midA = a.slice(start, endA);
      const midB = b.slice(start, endB);
      const ops = [];
      if (midA.length * midB.length > 1500000) {
        for (const line of midA) ops.push({ type: 'del', text: line });
        for (const line of midB) ops.push({ type: 'add', text: line });
      } else {
        const cols = midB.length + 1;
        const dp = new Uint32Array((midA.length + 1) * cols);
        for (let i = midA.length - 1; i >= 0; i -= 1) {
          for (let j = midB.length - 1; j >= 0; j -= 1) {
            dp[i * cols + j] =
              midA[i] === midB[j]
                ? dp[(i + 1) * cols + j + 1] + 1
                : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1]);
          }
        }
        let i = 0;
        let j = 0;
        while (i < midA.length && j < midB.length) {
          if (midA[i] === midB[j]) {
            ops.push({ type: 'same', text: midA[i] });
            i += 1;
            j += 1;
          } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
            ops.push({ type: 'del', text: midA[i] });
            i += 1;
          } else {
            ops.push({ type: 'add', text: midB[j] });
            j += 1;
          }
        }
        while (i < midA.length) {
          ops.push({ type: 'del', text: midA[i] });
          i += 1;
        }
        while (j < midB.length) {
          ops.push({ type: 'add', text: midB[j] });
          j += 1;
        }
      }
      const result = [];
      for (let i = 0; i < start; i += 1) result.push({ type: 'same', text: a[i] });
      for (const op of ops) result.push(op);
      for (let i = endA; i < a.length; i += 1) result.push({ type: 'same', text: a[i] });
      return result;
    }

    /** Modal shell for AI previews: focus trap, Escape and backdrop close. */
    function AiModal({ t, title, onClose, busy, children, footer }) {
      const dialogRef = React.useRef(null);
      const previousFocus = React.useRef(null);
      const busyRef = React.useRef(busy);
      const closeRef = React.useRef(onClose);
      busyRef.current = busy;
      closeRef.current = onClose;
      React.useEffect(() => {
        previousFocus.current = document.activeElement;
        const node = dialogRef.current;
        if (node !== null) {
          const first = node.querySelector('button:not([disabled])');
          if (first !== null) first.focus({ preventScroll: true });
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!busyRef.current) closeRef.current();
            return;
          }
          if (event.key !== 'Tab' || node === null) return;
          const focusable = Array.from(node.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'));
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
          document.removeEventListener('keydown', onKeyDown, true);
          const previous = previousFocus.current;
          if (previous !== null && typeof previous.focus === 'function' && document.contains(previous)) {
            previous.focus({ preventScroll: true });
          }
        };
      }, []);
      return createPortal(
        h(
          'div',
          {
            className: 'dsh-nb-aiOverlay',
            onMouseDown: (event) => {
              if (event.target === event.currentTarget && !busyRef.current) closeRef.current();
            },
          },
          h(
            'div',
            {
              ref: dialogRef,
              className: 'dsh-nb-aiDialog',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'dsh-nb-ai-title',
            },
            h(
              'header',
              { className: 'dsh-nb-aiHead' },
              h('h2', { id: 'dsh-nb-ai-title', className: 'dsh-nb-aiTitle' }, title),
              h(IconButton, { label: t('aiCancel'), icon: 'close', size: 16, disabled: busy, onClick: onClose }),
            ),
            h('div', { className: 'dsh-nb-aiBody' }, children),
            h('footer', { className: 'dsh-nb-aiFoot' }, footer),
          ),
        ),
        document.body,
      );
    }

    function AiOptimizeDialog({ t, preview, onCancel, onApply, busy, error }) {
      const rows = React.useMemo(() => diffLines(preview.original, preview.markdown), [preview.original, preview.markdown]);
      const actionLabels = {
        proofread: 'aiActionProofread',
        structure: 'aiActionStructure',
        format: 'aiActionFormat',
        summary: 'aiActionSummary',
      };
      return h(AiModal, {
        t,
        title: t('aiOptimizeTitle'),
        onClose: onCancel,
        busy,
        children: [
          h(
            'div',
            { key: 'meta', className: 'dsh-nb-aiMeta' },
            h('span', null, t('aiModelLabel', { model: preview.model || '—' })),
            h('span', { className: 'dsh-nb-aiBadge' }, t(actionLabels[preview.action] || 'aiOptimizeNote')),
          ),
          h(
            'div',
            { key: 'diff', className: 'dsh-nb-diff', role: 'region', 'aria-label': t('aiDiffLabel') },
            rows.map((row, index) =>
              h(
                'div',
                {
                  key: index,
                  className: 'dsh-nb-diffLine' + (row.type === 'add' ? ' isAdd' : row.type === 'del' ? ' isDel' : ''),
                },
                h('span', { className: 'dsh-nb-diffSign', 'aria-hidden': 'true' }, row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '),
                h('span', { className: 'dsh-nb-diffText' }, row.text === '' ? ' ' : row.text),
              ),
            ),
          ),
          error === null ? null : h('p', { key: 'err', className: 'dsh-nb-validation isBad', role: 'alert' }, error),
        ],
        footer: [
          h('button', { key: 'cancel', type: 'button', className: 'dsh-nb-btn', disabled: busy, onClick: onCancel }, t('aiCancel')),
          h(
            'button',
            { key: 'apply', type: 'button', className: 'dsh-nb-btn dsh-nb-btn-primary', disabled: busy, onClick: onApply },
            busy ? t('aiApplying') : t('aiApply'),
          ),
        ],
      });
    }

    function AiOrganizeDialog({ t, preview, onCancel, onApply, busy, error }) {
      const actions = Array.isArray(preview.actions) ? preview.actions : [];
      const formatAction = (action) => {
        if (action.type === 'create-folder') return t('aiCreateFolder', { path: action.path });
        if (action.type === 'move-note') return t('aiMoveNote', { from: action.from, to: action.to });
        if (action.type === 'rename-note') return t('aiRenameNote', { from: action.from, to: action.to });
        return JSON.stringify(action);
      };
      return h(AiModal, {
        t,
        title: t('aiOrganizeTitle'),
        onClose: onCancel,
        busy,
        children: [
          h('div', { key: 'meta', className: 'dsh-nb-aiMeta' }, h('span', null, t('aiModelLabel', { model: preview.model || '—' }))),
          preview.summary ? h('p', { key: 'summary', className: 'dsh-nb-aiSummary' }, preview.summary) : null,
          actions.length === 0
            ? h('p', { key: 'empty', className: 'dsh-nb-hint' }, t('aiPlanEmpty'))
            : h(
                'ol',
                { key: 'actions', className: 'dsh-nb-aiPlanList' },
                actions.map((action, index) => h('li', { key: index }, formatAction(action))),
              ),
          Array.isArray(preview.skipped) && preview.skipped.length > 0
            ? h('p', { key: 'skipped', className: 'dsh-nb-hint' }, t('aiSkipped', { count: preview.skipped.length }))
            : null,
          error === null ? null : h('p', { key: 'err', className: 'dsh-nb-validation isBad', role: 'alert' }, error),
        ],
        footer: [
          h('button', { key: 'cancel', type: 'button', className: 'dsh-nb-btn', disabled: busy, onClick: onCancel }, t('aiCancel')),
          h(
            'button',
            { key: 'apply', type: 'button', className: 'dsh-nb-btn dsh-nb-btn-primary', disabled: busy || actions.length === 0, onClick: onApply },
            busy ? t('aiApplying') : t('aiApply'),
          ),
        ],
      });
    }

    function NoteEditor(props) {
      const { note, store, t, state, autoFocusTitle, onNotice, onDownloaded, onDelete, onTitleFocused, onSaveNow } = props;
      const notesSettings = state.notesSettings || DEFAULT_NOTES_SETTINGS;
      const [titleDraft, setTitleDraft] = React.useState(note.title);
      const [mode, setMode] = React.useState(notesSettings.defaultMode === 'markdown' ? 'markdown' : 'wysiwyg');
      const [markdownDraft, setMarkdownDraft] = React.useState(note.content);
      const [dialog, setDialog] = React.useState(null);
      const [version, setVersion] = React.useState(0);
      const [fullscreen, setFullscreen] = React.useState(false);
      const [moreMenu, setMoreMenu] = React.useState(null);
      const [tableMenu, setTableMenu] = React.useState(null);
      const [aiInfo, setAiInfo] = React.useState(null);
      const [aiMenu, setAiMenu] = React.useState(null);
      const [aiBusy, setAiBusy] = React.useState(null);
      const [aiPreview, setAiPreview] = React.useState(null);
      const [aiError, setAiError] = React.useState(null);
      const titleRef = React.useRef(null);
      const hostRef = React.useRef(null);
      const tiptapHostRef = React.useRef(null);
      const suppressNativeMenuRef = React.useRef(false);
      const suppressTimerRef = React.useRef(null);
      const suppressCellSelectionRef = React.useRef(null);
      const suppressTextSelectionRef = React.useRef(null);
      const sourceRef = React.useRef(null);
      const editorRef = React.useRef(null);
      const lastMarkdownRef = React.useRef(note.content);
      const initializedRef = React.useRef(false);
      const extensions = React.useMemo(() => createEditorExtensions(t), [t]);

      const editor = useEditor({
        extensions,
        content: note.content,
        contentType: 'markdown',
        editorProps: {
          attributes: {
            class: 'dsh-nb-md dsh-nb-prose',
            spellcheck: 'false',
            'aria-label': t('editorLabel'),
          },
          handlePaste: (view, event) => {
            const clipboard = event.clipboardData;
            if (clipboard === null) return false;
            const text = clipboard.getData('text/plain');
            const instance = editorRef.current;
            if (instance === null) return false;

            const from = view.state.selection.$from;
            const inCodeBlock = from.parent.type.name === 'codeBlock';

            if (inCodeBlock) {
              // Pasting Mermaid into an existing unlabelled empty code block
              // (or replacing its whole content) turns it into a Mermaid
              // block; a paste in the middle of ordinary code is left alone.
              if (tryPasteMermaidIntoCodeBlock(view, text)) {
                event.preventDefault();
                return true;
              }
            } else {
              // Pasting bare Mermaid, an unlabelled Mermaid fence, or a
              // ```mermaid fence turns it into a Mermaid code block through
              // the normal Markdown insert path. Non-Mermaid rich pastes are
              // left for the existing handling below.
              const mermaidMarkdown = mermaidMarkdownForPastedText(text);
              if (mermaidMarkdown !== null) {
                event.preventDefault();
                window.setTimeout(() => {
                  if (instance.isDestroyed) return;
                  instance.commands.insertContent(mermaidMarkdown, { contentType: 'markdown' });
                }, 0);
                return true;
              }
            }

            // Code pastes (YAML/JSON/…), rich or plain, become a fenced code
            // block instead of being parsed as Markdown headings/lists.
            if (looksLikeCode(text)) {
              event.preventDefault();
              const language = guessCodeLanguage(text);
              const fence = '```' + language;
              const safe = text.includes('\n```') ? '````' : fence;
              window.setTimeout(() => {
                if (instance.isDestroyed) return;
                instance.commands.insertContent(safe + '\n' + text + '\n' + safe + '\n', { contentType: 'markdown' });
              }, 0);
              return true;
            }

            const html = clipboard.getData('text/html');
            if (html !== '' || !looksLikeMarkdown(text)) return false;
            event.preventDefault();
            window.setTimeout(() => {
              if (instance.isDestroyed) return;
              instance.commands.insertContent(text, { contentType: 'markdown' });
            }, 0);
            return true;
          },
        },
        onCreate: ({ editor: instance }) => {
          editorRef.current = instance;
          initializedRef.current = true;
          lastMarkdownRef.current = instance.getMarkdown();
        },
        onUpdate: ({ editor: instance }) => {
          setVersion((value) => value + 1);
          if (!initializedRef.current) return;
          const markdown = instance.getMarkdown();
          if (markdown === lastMarkdownRef.current) return;
          lastMarkdownRef.current = markdown;
          store.updateNoteContent(note.id, markdown);
        },
        onSelectionUpdate: () => setVersion((value) => value + 1),
      });

      React.useEffect(() => {
        if (!autoFocusTitle) return;
        const node = titleRef.current;
        if (node !== null) {
          node.focus();
          node.select();
        }
        if (onTitleFocused) onTitleFocused();
        // Mount-time request only: the editor remounts per note.
      }, []);

      React.useEffect(() => {
        const handle = () => setFullscreen(document.fullscreenElement === hostRef.current);
        document.addEventListener('fullscreenchange', handle);
        return () => document.removeEventListener('fullscreenchange', handle);
      }, []);

      // DSH's Electron main process shows its own edit menu on every right-click
      // in an editable area. Temporarily leave edit mode while the context menu
      // opens in a table so only our table menu appears.
      React.useEffect(() => {
        const node = tiptapHostRef.current;
        if (node === null || !editor) return undefined;
        const hideEditableForContextMenu = (event) => {
          if (event.button !== 2) return;
          const target = event.target;
          if (!(target instanceof Element) || target.closest('td, th') === null) return;
          // Remember a multi-cell selection before the browser/ProseMirror
          // collapses it to the right-click position.
          const selection = editor.state.selection;
          suppressCellSelectionRef.current =
            selection instanceof CellSelection
              ? { anchor: selection.$anchorCell.pos, head: selection.$headCell.pos }
              : null;
          // Keep an ordinary text selection when the right-click lands inside
          // it (the same way native context menus do); Cut/Copy must see it.
          suppressTextSelectionRef.current =
            !(selection instanceof CellSelection) && !selection.empty
              ? { anchor: selection.anchor, head: selection.head }
              : null;
          suppressNativeMenuRef.current = true;
          editor.setEditable(false);
          if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
          // Context menus open after mousedown, so keep edit mode off until our
          // onContextMenu handler has run. Restore anyway if none follows.
          suppressTimerRef.current = window.setTimeout(() => {
            suppressTimerRef.current = null;
            suppressCellSelectionRef.current = null;
            suppressTextSelectionRef.current = null;
            if (suppressNativeMenuRef.current) {
              suppressNativeMenuRef.current = false;
              if (!editor.isDestroyed) editor.setEditable(true);
            }
          }, 1000);
        };
        node.addEventListener('mousedown', hideEditableForContextMenu, true);
        return () => {
          node.removeEventListener('mousedown', hideEditableForContextMenu, true);
          if (suppressTimerRef.current !== null) {
            window.clearTimeout(suppressTimerRef.current);
            suppressTimerRef.current = null;
          }
          suppressCellSelectionRef.current = null;
          suppressTextSelectionRef.current = null;
          if (suppressNativeMenuRef.current) {
            suppressNativeMenuRef.current = false;
            if (!editor.isDestroyed) editor.setEditable(true);
          }
        };
      }, [editor]);

      React.useEffect(() => {
        let alive = true;
        store
          .aiInfo()
          .then((info) => {
            if (alive) setAiInfo(info);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, [store]);

      const focusEditor = () => {
        if (editor) editor.commands.focus('end');
      };

      const commitTitle = () => {
        const trimmed = titleDraft.trim();
        if (trimmed === '') {
          const fallback = t('untitledNote');
          setTitleDraft(fallback);
          store.renameNote(note.id, fallback);
          return;
        }
        if (trimmed !== note.title) store.renameNote(note.id, trimmed);
      };

      const copyMarkdown = async () => {
        try {
          await navigator.clipboard.writeText(note.content);
          onNotice(t('copied'));
        } catch (error) {
          onNotice(t('copyFailed'));
        }
      };

      const downloadMarkdown = async () => {
        const report = typeof onDownloaded === 'function'
          ? onDownloaded
          : (value) => onNotice(value.error ? t('downloadFailed', { error: value.error }) : t('downloadSaved', { path: value.path }));
        try {
          // The host reads the file so the downloaded copy includes edits
          // that are still waiting in the autosave debounce.
          if (store.getSnapshot().dirty) {
            const saved = await store.flush();
            if (saved === false) {
              report({ error: t('saveFailed') });
              return;
            }
          }
          const result = await store.downloadNote(note.id);
          report({ path: result.path });
        } catch (error) {
          report({ error: errorMessage(error) });
        }
      };

      const chain = (action) => {
        if (!editor) return;
        action(editor.chain().focus()).run();
      };

      const selectedText = () => {
        if (!editor) return '';
        const { from, to } = editor.state.selection;
        return from === to ? '' : editor.state.doc.textBetween(from, to, ' ');
      };

      const applyDialog = ({ url, text }) => {
        const kind = dialog === null ? null : dialog.kind;
        setDialog(null);
        if (mode === 'markdown') {
          if (kind === 'link') mdWrap('[', '](' + url + ')');
          return;
        }
        if (!editor) return;
        if (kind === 'image') {
          editor.chain().focus().setImage({ src: url, alt: text || undefined }).run();
          return;
        }
        if (editor.state.selection.empty) {
          editor
            .chain()
            .focus()
            .insertContent({
              type: 'text',
              text: text || url,
              marks: [{ type: 'link', attrs: { href: url } }],
            })
            .run();
        } else {
          editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
        }
      };

      const toggleFullscreen = async () => {
        const host = hostRef.current;
        if (host === null) return;
        try {
          if (document.fullscreenElement === host) await document.exitFullscreen();
          else await host.requestFullscreen();
        } catch (error) {
          onNotice(t('fullscreenFailed'));
        }
      };

      const showSource = () => {
        if (!editor) return;
        setMarkdownDraft(editor.getMarkdown());
        setMode('markdown');
      };

      const applySource = () => {
        if (!editor) {
          setMode('wysiwyg');
          return;
        }
        editor.commands.setContent(markdownDraft, { contentType: 'markdown' });
        const markdown = editor.getMarkdown();
        lastMarkdownRef.current = markdown;
        store.updateNoteContent(note.id, markdown);
        store.flush();
        setMode('wysiwyg');
        editor.commands.focus('end');
      };

      const sourceSelection = () => {
        const node = sourceRef.current;
        if (node === null) return { text: markdownDraft, start: markdownDraft.length, end: markdownDraft.length };
        return { text: markdownDraft, start: node.selectionStart, end: node.selectionEnd };
      };
      const replaceSourceDraft = (next, start, end) => {
        setMarkdownDraft(next);
        window.setTimeout(() => {
          const node = sourceRef.current;
          if (node === null) return;
          node.focus();
          node.setSelectionRange(start, end);
        }, 0);
      };
      const mdWrap = (before, after = before) => {
        const { text, start, end } = sourceSelection();
        const selected = text.slice(start, end);
        const next = text.slice(0, start) + before + selected + after + text.slice(end);
        replaceSourceDraft(next, start + before.length, end + before.length);
      };
      const mdPrefixLines = (prefix) => {
        const { text, start, end } = sourceSelection();
        const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const lineEndRaw = text.indexOf('\n', end);
        const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
        const lines = text.slice(lineStart, lineEnd).split('\n');
        const remove = lines.every((line) => line.startsWith(prefix));
        const nextLines = remove ? lines.map((line) => line.slice(prefix.length)) : lines.map((line) => prefix + line);
        const joined = nextLines.join('\n');
        replaceSourceDraft(text.slice(0, lineStart) + joined + text.slice(lineEnd), lineStart, lineStart + joined.length);
      };
      const mdHeading = (level) => {
        const { text, start, end } = sourceSelection();
        const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const lineEndRaw = text.indexOf('\n', end);
        const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
        const stripped = text.slice(lineStart, lineEnd).replace(/^#{1,6}\s+/, '');
        const next = level === 0 ? stripped : '#'.repeat(level) + ' ' + stripped;
        replaceSourceDraft(text.slice(0, lineStart) + next + text.slice(lineEnd), lineStart, lineStart + next.length);
      };
      const mdCodeBlock = () => {
        const { text, start, end } = sourceSelection();
        const selected = text.slice(start, end);
        const fence = text.includes('\n```') ? '````' : '```';
        const block = fence + '\n' + selected + '\n' + fence;
        replaceSourceDraft(text.slice(0, start) + block + text.slice(end), start + block.length, start + block.length);
      };
      const mdHr = () => {
        const { text, start, end } = sourceSelection();
        const block = '\n---\n';
        replaceSourceDraft(text.slice(0, start) + block + text.slice(end), start + block.length, start + block.length);
      };

      const content = mode === 'markdown' ? markdownDraft : note.content;
      const characters = content.replace(/\s/g, '').length;
      const lineCount = content === '' ? 1 : content.split('\n').length;
      const active = (name, attrs) => (editor ? editor.isActive(name, attrs) : false);
      const canUndo = editor ? editor.can().undo() : false;
      const canRedo = editor ? editor.can().redo() : false;
      const tool = (key, labelKey, icon, onClick, options) =>
        h(EditorTool, {
          key,
          label: t(labelKey),
          icon,
          glyph: options === undefined ? undefined : options.glyph,
          active: options === undefined ? undefined : options.active,
          disabled: options === undefined ? undefined : options.disabled,
          onClick,
        });

      const closeMenus = React.useCallback(() => {
        setMoreMenu(null);
        setTableMenu(null);
      }, []);

      const runMenuAction = (action) => {
        setMoreMenu(null);
        setTableMenu(null);
        action();
      };

      const applePlatform = React.useMemo(() => isApplePlatform(), []);
      const clipboardDisabled = editor === null ? { cut: true, copy: true, paste: false, pastePlain: false } : clipboardMenuDisabled(editor.state);

      const reportClipboardResult = (kind, result) => {
        if (result && result.ok === true) {
          if (kind === 'copy') onNotice(t('clipboardCopied'));
          else if (kind === 'cut') onNotice(t('clipboardCutDone'));
          return;
        }
        if (kind === 'copy' || kind === 'cut') {
          onNotice(t('clipboardWriteFailed', { shortcut: clipboardShortcut(kind, applePlatform) }));
          return;
        }
        if (result && result.reason === 'empty') {
          onNotice(t('clipboardEmpty', { shortcut: clipboardShortcut('paste', applePlatform) }));
        } else {
          onNotice(t('clipboardReadBlocked', { shortcut: clipboardShortcut('paste', applePlatform) }));
        }
      };

      /**
       * Cut/Copy/Paste from the context menu use the same helpers as any future
       * entry point. Read happens synchronously in the click handler (so the
       * user gesture is still active for navigator.clipboard.read()).
       */
      const runClipboardAction = (kind) => {
        if (editor === null) return;
        const request =
          kind === 'copy'
            ? copyEditorSelection(editor)
            : kind === 'cut'
              ? cutEditorSelection(editor)
              : pasteFromClipboard(editor, { plain: kind === 'pastePlain' });
        void Promise.resolve(request)
          .then((result) => reportClipboardResult(kind, result))
          .catch((error) => reportClipboardResult(kind, { ok: false, error }));
      };

      const toggleMoreMenu = (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const width = 232;
        const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
        const below = rect.bottom + 6;
        const top = below + 440 <= window.innerHeight ? below : Math.max(8, rect.top - 440);
        setTableMenu(null);
        setMoreMenu((current) => (current === null ? { left, top } : null));
      };

      const openTableMenu = (event) => {
        if (mode !== 'wysiwyg' || editor === null) return;
        const target = event.target;
        if (!(target instanceof Element) || target.closest('td, th') === null) return;
        event.preventDefault();
        const coords = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        const savedCells = suppressCellSelectionRef.current;
        suppressCellSelectionRef.current = null;
        const savedText = suppressTextSelectionRef.current;
        suppressTextSelectionRef.current = null;
        const restore = () => {
          if (suppressTimerRef.current !== null) {
            window.clearTimeout(suppressTimerRef.current);
            suppressTimerRef.current = null;
          }
          if (suppressNativeMenuRef.current) {
            suppressNativeMenuRef.current = false;
            if (!editor.isDestroyed) editor.setEditable(true);
          }
          if (editor.isDestroyed) return;
          if (savedCells !== null) {
            // Restore the multi-cell selection so Merge/Split stay available.
            try {
              const doc = editor.state.doc;
              const anchor = Math.max(0, Math.min(savedCells.anchor, doc.content.size));
              const head = Math.max(0, Math.min(savedCells.head, doc.content.size));
              editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(doc, anchor, head)));
              editor.view.focus();
              setVersion((value) => value + 1);
              return;
            } catch (error) {
              /* fall through to the caret at the click position */
            }
          }
          if (savedText !== null && coords !== null && coords.pos >= Math.min(savedText.anchor, savedText.head) && coords.pos <= Math.max(savedText.anchor, savedText.head)) {
            // The right-click was inside the text selection: keep it instead of
            // collapsing, so the context menu's Cut/Copy act on what was selected.
            try {
              const doc = editor.state.doc;
              const anchor = Math.max(0, Math.min(savedText.anchor, doc.content.size));
              const head = Math.max(0, Math.min(savedText.head, doc.content.size));
              editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, anchor, head)));
              editor.view.focus();
              setVersion((value) => value + 1);
              return;
            } catch (error) {
              /* fall through to the caret at the click position */
            }
          }
          if (coords) editor.chain().focus().setTextSelection(coords.pos).run();
        };
        window.setTimeout(restore, 0);
        setMoreMenu(null);
        setTableMenu({
          left: Math.max(8, Math.min(event.clientX, window.innerWidth - 240)),
          top: Math.max(8, Math.min(event.clientY, window.innerHeight - 540)),
        });
      };

      const attrActive = (attrs) => (editor ? editor.isActive(attrs) : false);
      const colorActive = (value) => {
        if (!editor) return false;
        const stored = editor.getAttributes('textStyle')?.color;
        return typeof stored === 'string' && stored.toLowerCase() === value.toLowerCase();
      };

      const moreMenuItems = [
        h(EditorMenuItem, { key: 'h4', glyph: 'H4', label: t('toolH4'), active: active('heading', { level: 4 }), onClick: () => runMenuAction(() => chain((c) => c.toggleHeading({ level: 4 }))) }),
        h(EditorMenuItem, { key: 'h5', glyph: 'H5', label: t('toolH5'), active: active('heading', { level: 5 }), onClick: () => runMenuAction(() => chain((c) => c.toggleHeading({ level: 5 }))) }),
        h(EditorMenuItem, { key: 'h6', glyph: 'H6', label: t('toolH6'), active: active('heading', { level: 6 }), onClick: () => runMenuAction(() => chain((c) => c.toggleHeading({ level: 6 }))) }),
        h('span', { key: 'more-sep-1', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'align-left', icon: 'alignLeft', label: t('toolAlignLeft'), active: attrActive({ textAlign: 'left' }), onClick: () => runMenuAction(() => chain((c) => c.toggleTextAlign('left'))) }),
        h(EditorMenuItem, { key: 'align-center', icon: 'alignCenter', label: t('toolAlignCenter'), active: attrActive({ textAlign: 'center' }), onClick: () => runMenuAction(() => chain((c) => c.toggleTextAlign('center'))) }),
        h(EditorMenuItem, { key: 'align-right', icon: 'alignRight', label: t('toolAlignRight'), active: attrActive({ textAlign: 'right' }), onClick: () => runMenuAction(() => chain((c) => c.toggleTextAlign('right'))) }),
        h(EditorMenuItem, { key: 'align-justify', icon: 'alignJustify', label: t('toolAlignJustify'), active: attrActive({ textAlign: 'justify' }), onClick: () => runMenuAction(() => chain((c) => c.toggleTextAlign('justify'))) }),
        h('span', { key: 'more-sep-2', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'highlight', icon: 'highlight', label: t('toolHighlight'), active: active('highlight'), onClick: () => runMenuAction(() => chain((c) => c.toggleHighlight())) }),
        h(
          'div',
          { key: 'colors', className: 'dsh-nb-menuColorBlock' },
          h('div', { className: 'dsh-nb-menuSubLabel' }, t('toolTextColor')),
          h(
            'div',
            { className: 'dsh-nb-swatches' },
            TEXT_COLORS.map(([hex]) =>
              h('button', {
                key: hex,
                type: 'button',
                role: 'menuitemradio',
                'aria-checked': colorActive(hex),
                'aria-label': t('toolTextColor') + ' ' + hex,
                className: 'dsh-nb-swatch' + (colorActive(hex) ? ' isOn' : ''),
                style: { background: hex },
                onClick: () => runMenuAction(() => chain((c) => c.setColor(hex))),
              }),
            ),
          ),
          h('button', { type: 'button', className: 'dsh-nb-menuReset', onClick: () => runMenuAction(() => chain((c) => c.unsetColor())) }, t('toolColorClear')),
        ),
        h(EditorMenuItem, { key: 'superscript', glyph: 'x²', label: t('toolSuperscript'), active: active('superscript'), onClick: () => runMenuAction(() => chain((c) => c.toggleSuperscript())) }),
        h(EditorMenuItem, { key: 'subscript', glyph: 'x₂', label: t('toolSubscript'), active: active('subscript'), onClick: () => runMenuAction(() => chain((c) => c.toggleSubscript())) }),
        h('span', { key: 'more-sep-3', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'clear-format', icon: 'clearFormat', label: t('toolClearFormatting'), onClick: () => runMenuAction(() => chain((c) => c.clearNodes().unsetAllMarks())) }),
      ];

      const tableMenuItems = [
        h(EditorMenuItem, { key: 'clip-cut', icon: 'cut', label: t('clipboardCut'), shortcut: clipboardShortcut('cut', applePlatform), disabled: clipboardDisabled.cut, onClick: () => runMenuAction(() => runClipboardAction('cut')) }),
        h(EditorMenuItem, { key: 'clip-copy', icon: 'copy', label: t('clipboardCopy'), shortcut: clipboardShortcut('copy', applePlatform), disabled: clipboardDisabled.copy, onClick: () => runMenuAction(() => runClipboardAction('copy')) }),
        h(EditorMenuItem, { key: 'clip-paste', icon: 'paste', label: t('clipboardPaste'), shortcut: clipboardShortcut('paste', applePlatform), onClick: () => runMenuAction(() => runClipboardAction('paste')) }),
        h(EditorMenuItem, { key: 'clip-paste-plain', glyph: 'T', label: t('clipboardPastePlain'), shortcut: clipboardShortcut('pastePlain', applePlatform), onClick: () => runMenuAction(() => runClipboardAction('pastePlain')) }),
        h('span', { key: 'table-sep-0', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'row-before', icon: 'table', label: t('tableAddRowBefore'), onClick: () => runMenuAction(() => chain((c) => c.addRowBefore())) }),
        h(EditorMenuItem, { key: 'row-after', icon: 'table', label: t('tableAddRowAfter'), onClick: () => runMenuAction(() => chain((c) => c.addRowAfter())) }),
        h('span', { key: 'table-sep-1', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'col-before', icon: 'table', label: t('tableAddColumnBefore'), onClick: () => runMenuAction(() => chain((c) => c.addColumnBefore())) }),
        h(EditorMenuItem, { key: 'col-after', icon: 'table', label: t('tableAddColumnAfter'), onClick: () => runMenuAction(() => chain((c) => c.addColumnAfter())) }),
        h('span', { key: 'table-sep-2', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'del-row', icon: 'trash', label: t('tableDeleteRow'), onClick: () => runMenuAction(() => chain((c) => c.deleteRow())) }),
        h(EditorMenuItem, { key: 'del-col', icon: 'trash', label: t('tableDeleteColumn'), onClick: () => runMenuAction(() => chain((c) => c.deleteColumn())) }),
        h(EditorMenuItem, { key: 'del-table', icon: 'trash', label: t('tableDeleteTable'), onClick: () => runMenuAction(() => chain((c) => c.deleteTable())) }),
        h('span', { key: 'table-sep-3', className: 'dsh-nb-menuSep', role: 'separator' }),
        h(EditorMenuItem, { key: 'merge', icon: 'table', label: t('tableMergeCells'), disabled: editor ? !editor.can().mergeCells() : true, onClick: () => runMenuAction(() => chain((c) => c.mergeCells())) }),
        h(EditorMenuItem, { key: 'split', icon: 'table', label: t('tableSplitCell'), disabled: editor ? !editor.can().splitCell() : true, onClick: () => runMenuAction(() => chain((c) => c.splitCell())) }),
        h(EditorMenuItem, { key: 'header-row', icon: 'table', label: t('tableToggleHeaderRow'), active: editor ? editor.isActive('tableHeader') : false, onClick: () => runMenuAction(() => chain((c) => c.toggleHeaderRow())) }),
      ];

      const noteProtected = isProtectedPath(note.path);
      const aiReady = aiInfo?.available === true;
      const aiUnavailableText = aiInfo?.error || t('aiUnavailable');
      const closeAiMenu = React.useCallback(() => setAiMenu(null), []);

      const toggleAiMenu = (event) => {
        if (noteProtected || aiBusy !== null) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const width = 224;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 230));
        const open = (info) => {
          if (!info || info.available !== true) {
            onNotice(info?.error || t('aiUnavailable'));
            return;
          }
          setMoreMenu(null);
          setTableMenu(null);
          setAiMenu((current) => (current === null ? { left, top } : null));
        };
        if (aiReady) {
          open(aiInfo);
          return;
        }
        store
          .aiInfo()
          .then((info) => {
            setAiInfo(info);
            open(info);
          })
          .catch(() => open(null));
      };

      const runAiOptimize = async (action) => {
        if (aiBusy !== null) return;
        setAiMenu(null);
        if (!aiReady || noteProtected) {
          onNotice(noteProtected ? t('aiProtectedNotice') : aiUnavailableText);
          return;
        }
        setAiBusy(action);
        setAiError(null);
        try {
          const result = await store.aiOptimize(note.path, action);
          setAiPreview({ kind: 'optimize', action: result.action, markdown: result.markdown, model: result.model, original: note.content });
        } catch (error) {
          onNotice(t('aiFailed') + ': ' + errorMessage(error));
        } finally {
          setAiBusy(null);
        }
      };

      const runAiOrganize = async () => {
        if (aiBusy !== null) return;
        let info = aiInfo;
        if (!info || info.available !== true) {
          try {
            info = await store.aiInfo();
            setAiInfo(info);
          } catch (error) {
            info = null;
          }
        }
        if (!info || info.available !== true) {
          onNotice(info?.error || t('aiUnavailable'));
          return;
        }
        setAiBusy('organize');
        setAiError(null);
        try {
          const plan = await store.aiOrganize();
          setAiPreview({
            kind: 'organize',
            actions: plan.actions || [],
            skipped: plan.skipped || [],
            summary: plan.summary || '',
            model: plan.model || '',
          });
        } catch (error) {
          onNotice(t('aiFailed') + ': ' + errorMessage(error));
        } finally {
          setAiBusy(null);
        }
      };

      const applyAiOptimize = async () => {
        if (aiPreview?.kind !== 'optimize' || aiBusy !== null) return;
        if (note.content !== aiPreview.original) {
          setAiError(t('aiStalePreview'));
          return;
        }
        setAiBusy('apply');
        setAiError(null);
        try {
          await store.applyAiContent(note.id, aiPreview.markdown);
          setAiPreview(null);
          onNotice(t('aiApplied'));
        } catch (error) {
          setAiError(errorMessage(error));
        } finally {
          setAiBusy(null);
        }
      };

      const applyAiOrganize = async () => {
        if (aiPreview?.kind !== 'organize' || aiBusy !== null) return;
        const before = note.id;
        setAiBusy('apply');
        setAiError(null);
        try {
          // Make sure edits typed while the plan was being generated reach disk
          // before any note is moved.
          const snapshot = typeof store.getSnapshot === 'function' ? store.getSnapshot() : null;
          if (snapshot !== null && snapshot.dirty) {
            const flushed = await store.flush();
            if (flushed === false) {
              setAiError(t('saveFailed'));
              return;
            }
          }
          const result = await store.aiApplyOrganize(aiPreview.actions);
          setAiPreview(null);
          await store.refreshTree();
          const moved = (result.applied || []).find((item) => item.from === before);
          if (moved && moved.path && moved.path !== before) {
            try {
              await store.selectNote(moved.path);
            } catch (error) {
              /* selection is optional */
            }
          }
          onNotice(
            t('aiApplyResult', {
              applied: (result.applied || []).length,
              skipped: (result.skipped || []).length,
              failed: (result.errors || []).length,
            }),
          );
        } catch (error) {
          setAiError(errorMessage(error));
        } finally {
          setAiBusy(null);
        }
      };

      const aiMenuItems = [
        h(EditorMenuItem, { key: 'proofread', icon: 'sparkles', label: t('aiActionProofread'), onClick: () => void runAiOptimize('proofread') }),
        h(EditorMenuItem, { key: 'structure', icon: 'sparkles', label: t('aiActionStructure'), onClick: () => void runAiOptimize('structure') }),
        h(EditorMenuItem, { key: 'format', icon: 'sparkles', label: t('aiActionFormat'), onClick: () => void runAiOptimize('format') }),
        h(EditorMenuItem, { key: 'summary', icon: 'sparkles', label: t('aiActionSummary'), onClick: () => void runAiOptimize('summary') }),
      ];

      return h(
        'div',
        {
          className: 'dsh-nb-editor',
          ref: hostRef,
          'aria-label': t('editorLabel'),
          style: {
            '--dsh-nb-editor-font-size': notesSettings.fontSize + 'px',
            '--dsh-nb-editor-line-width':
              notesSettings.lineWidthMode === 'custom'
                ? notesSettings.lineWidth + 'px'
                : 'min(100%, ' + AUTO_LINE_WIDTH_MAX + 'px)',
          },
        },
        h(
          'header',
          { className: 'dsh-nb-editorHead' },
          h('input', {
            ref: titleRef,
            type: 'text',
            className: 'dsh-nb-titleInput',
            value: titleDraft,
            placeholder: t('titlePlaceholder'),
            'aria-label': t('titlePlaceholder'),
            spellCheck: false,
            onChange: (event) => setTitleDraft(event.target.value),
            onBlur: commitTitle,
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                focusEditor();
              }
            },
          }),
          h(
            'div',
            { className: 'dsh-nb-aiActions' },
            h(
              'span',
              { 'data-menu-owner': 'ai', className: 'dsh-nb-aiWrap' },
              h(IconButton, {
                label: noteProtected ? t('aiProtectedTooltip') : aiReady ? t('aiOptimizeNote') : aiUnavailableText,
                icon: 'sparkles',
                size: 15,
                className: 'dsh-nb-aiBtn',
                disabled: noteProtected || aiBusy !== null,
                onClick: toggleAiMenu,
              }),
            ),
            h(IconButton, {
              label: aiReady ? t('aiOrganizeFolders') : aiUnavailableText,
              icon: 'organize',
              size: 15,
              className: 'dsh-nb-aiBtn',
              disabled: aiBusy !== null,
              onClick: () => void runAiOrganize(),
            }),
            aiBusy === null || aiPreview !== null
              ? null
              : h('span', { className: 'dsh-nb-aiBusy', role: 'status', 'aria-live': 'polite' }, t('aiWorking')),
          ),
          h(
            'div',
            { className: 'dsh-nb-editorMeta' },
            h('span', null, t('updatedAt', { time: formatStamp(note.updatedAt) })),
          ),
          h(
            'div',
            { className: 'dsh-nb-editorActions' },
            h(IconButton, { label: t('copy'), icon: 'copy', size: 15, onClick: copyMarkdown }),
            h(IconButton, { label: t('download'), icon: 'download', size: 15, onClick: () => void downloadMarkdown() }),
            h(IconButton, {
              label: t('deleteNote'),
              icon: 'trash',
              size: 15,
              className: 'isDanger',
              onClick: () => onDelete(note),
            }),
          ),
        ),
        mode === 'wysiwyg'
          ? h(
              'div',
              { className: 'dsh-nb-toolbar', role: 'toolbar', 'aria-label': t('formattingLabel') },
              h(
                'div',
                { className: 'dsh-nb-toolbarScroll' },
                tool('undo', 'toolUndo', 'undo', () => chain((c) => c.undo()), { disabled: !canUndo }),
                tool('redo', 'toolRedo', 'redo', () => chain((c) => c.redo()), { disabled: !canRedo }),
                h('span', { className: 'dsh-nb-divider', key: 'divider-1' }),
                tool('paragraph', 'toolParagraph', null, () => chain((c) => c.setParagraph()), {
                  glyph: 'P',
                  active: active('paragraph'),
                }),
                tool('h1', 'toolH1', null, () => chain((c) => c.toggleHeading({ level: 1 })), {
                  glyph: 'H1',
                  active: active('heading', { level: 1 }),
                }),
                tool('h2', 'toolH2', null, () => chain((c) => c.toggleHeading({ level: 2 })), {
                  glyph: 'H2',
                  active: active('heading', { level: 2 }),
                }),
                tool('h3', 'toolH3', null, () => chain((c) => c.toggleHeading({ level: 3 })), {
                  glyph: 'H3',
                  active: active('heading', { level: 3 }),
                }),
                h('span', { className: 'dsh-nb-divider', key: 'divider-2' }),
                tool('bold', 'toolBold', 'bold', () => chain((c) => c.toggleBold()), { active: active('bold') }),
                tool('italic', 'toolItalic', 'italic', () => chain((c) => c.toggleItalic()), { active: active('italic') }),
                tool('underline', 'toolUnderline', 'underline', () => chain((c) => c.toggleUnderline()), {
                  active: active('underline'),
                }),
                tool('strike', 'toolStrike', 'strike', () => chain((c) => c.toggleStrike()), { active: active('strike') }),
                tool('code', 'toolCode', 'code', () => chain((c) => c.toggleCode()), { active: active('code') }),
                h('span', { className: 'dsh-nb-divider', key: 'divider-3' }),
                tool('quote', 'toolQuote', 'quote', () => chain((c) => c.toggleBlockquote()), {
                  active: active('blockquote'),
                }),
                tool('ul', 'toolUl', 'ul', () => chain((c) => c.toggleBulletList()), { active: active('bulletList') }),
                tool('ol', 'toolOl', null, () => chain((c) => c.toggleOrderedList()), {
                  glyph: '1.',
                  active: active('orderedList'),
                }),
                tool('task', 'toolTask', 'task', () => chain((c) => c.toggleTaskList()), { active: active('taskList') }),
                h('span', { className: 'dsh-nb-divider', key: 'divider-4' }),
                tool('codeblock', 'toolCodeBlock', 'codeblock', () => chain((c) => c.toggleCodeBlock()), {
                  active: active('codeBlock'),
                }),
                tool('hr', 'toolHr', 'hr', () => chain((c) => c.setHorizontalRule())),
                tool('table', 'toolTable', 'table', () =>
                  chain((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })),
                ),
                tool('link', 'toolLink', 'link', () => setDialog({ kind: 'link', text: selectedText() }), {
                  active: active('link'),
                }),
                tool('image', 'toolImage', 'image', () => setDialog({ kind: 'image' })),
                h('span', { className: 'dsh-nb-divider', key: 'divider-5' }),
                tool('fullscreen', fullscreen ? 'toolExitFullscreen' : 'toolFullscreen', fullscreen ? 'fullscreenExit' : 'fullscreen', toggleFullscreen, {
                  active: fullscreen,
                }),
                h(
                  'span',
                  { key: 'more', 'data-menu-owner': 'more', className: 'dsh-nb-moreWrap' },
                  tool('more', 'toolMore', 'more', toggleMoreMenu, { active: moreMenu !== null }),
                ),
              ),
              h(
                TipButton,
                {
                  label: t('viewSource'),
                  className: 'dsh-nb-sourceToggle',
                  disabled: !editor,
                  onClick: showSource,
                },
                h(Icon, { name: 'code', size: 14 }),
              ),
            )
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'dsh-nb-sourceToolbar' },
                h('span', { className: 'dsh-nb-sourceHint' }, t('sourceHint')),
                h('button', { type: 'button', className: 'dsh-nb-btn', onClick: () => setMode('wysiwyg') }, t('cancel')),
                h('button', { type: 'button', className: 'dsh-nb-btn dsh-nb-btn-primary', onClick: applySource }, t('applySource')),
              ),
              h(
                'div',
                { className: 'dsh-nb-toolbar', role: 'toolbar', 'aria-label': t('formattingLabel') },
                h(
                  'div',
                  { className: 'dsh-nb-toolbarScroll' },
                  h(EditorTool, { key: 'md-paragraph', label: t('toolParagraph'), glyph: 'P', onClick: () => mdHeading(0) }),
                  h(EditorTool, { key: 'md-h1', label: t('toolH1'), glyph: 'H1', onClick: () => mdHeading(1) }),
                  h(EditorTool, { key: 'md-h2', label: t('toolH2'), glyph: 'H2', onClick: () => mdHeading(2) }),
                  h(EditorTool, { key: 'md-h3', label: t('toolH3'), glyph: 'H3', onClick: () => mdHeading(3) }),
                  h('span', { className: 'dsh-nb-divider', key: 'md-divider-1' }),
                  h(EditorTool, { key: 'md-bold', label: t('toolBold'), icon: 'bold', onClick: () => mdWrap('**') }),
                  h(EditorTool, { key: 'md-italic', label: t('toolItalic'), icon: 'italic', onClick: () => mdWrap('*') }),
                  h(EditorTool, { key: 'md-strike', label: t('toolStrike'), icon: 'strike', onClick: () => mdWrap('~~') }),
                  h(EditorTool, { key: 'md-code', label: t('toolCode'), icon: 'code', onClick: () => mdWrap('`') }),
                  h('span', { className: 'dsh-nb-divider', key: 'md-divider-2' }),
                  h(EditorTool, { key: 'md-quote', label: t('toolQuote'), icon: 'quote', onClick: () => mdPrefixLines('> ') }),
                  h(EditorTool, { key: 'md-ul', label: t('toolUl'), icon: 'ul', onClick: () => mdPrefixLines('- ') }),
                  h(EditorTool, { key: 'md-ol', label: t('toolOl'), glyph: '1.', onClick: () => mdPrefixLines('1. ') }),
                  h('span', { className: 'dsh-nb-divider', key: 'md-divider-3' }),
                  h(EditorTool, { key: 'md-codeblock', label: t('toolCodeBlock'), icon: 'codeblock', onClick: mdCodeBlock }),
                  h(EditorTool, { key: 'md-hr', label: t('toolHr'), icon: 'hr', onClick: mdHr }),
                  h(EditorTool, { key: 'md-link', label: t('toolLink'), icon: 'link', onClick: () => setDialog({ kind: 'link', text: '' }) }),
                ),
              ),
            ),
        h(
          'div',
          { className: 'dsh-nb-editorBody' },
          h(
            'div',
            { ref: tiptapHostRef, className: 'dsh-nb-tiptapHost', style: mode === 'markdown' ? { display: 'none' } : undefined, onContextMenu: openTableMenu },
            editor === null ? null : h(EditorContent, { editor }),
          ),
          mode === 'markdown'
            ? h('textarea', {
                ref: sourceRef,
                className: 'dsh-nb-sourceArea',
                value: markdownDraft,
                spellCheck: false,
                'aria-label': t('viewSource'),
                onChange: (event) => setMarkdownDraft(event.target.value),
              })
            : null,
        ),
        state.conflict !== null && state.conflict.noteId === note.id
          ? h(
              'div',
              { className: 'dsh-nb-conflict', role: 'alert' },
              h('span', null, t('conflictTitle')),
              h('button', { type: 'button', className: 'dsh-nb-btn', onClick: () => void store.resolveConflictKeepLocal(note.id) }, t('conflictKeepLocal')),
              h('button', { type: 'button', className: 'dsh-nb-btn dsh-nb-btn-primary', onClick: () => store.resolveConflictUseDisk(note.id) }, t('conflictUseDisk')),
            )
          : null,
        h(
          'footer',
          { className: 'dsh-nb-status' },
          h('span', null, t('characters', { count: characters })),
          h('span', null, t('lines', { count: lineCount })),
          h('span', { className: 'dsh-nb-statusSpacer' }),
          h('span', { role: 'status', 'aria-live': 'polite' }, saveStateLabel(state, t)),
        ),
        dialog === null
          ? null
          : h(EditorDialog, {
              t,
              kind: dialog.kind,
              initialText: dialog.text || '',
              onCancel: () => setDialog(null),
              onConfirm: applyDialog,
            }),
        moreMenu === null
          ? null
          : h(
              EditorMenu,
              {
                label: t('toolMore'),
                owner: 'more',
                onClose: closeMenus,
                style: { left: moreMenu.left + 'px', top: moreMenu.top + 'px', width: '232px' },
              },
              moreMenuItems,
            ),
        tableMenu === null
          ? null
          : h(
              EditorMenu,
              {
                label: t('tableMenuLabel'),
                onClose: closeMenus,
                style: { left: tableMenu.left + 'px', top: tableMenu.top + 'px', width: '220px' },
              },
              tableMenuItems,
            ),
        aiMenu === null
          ? null
          : h(
              EditorMenu,
              {
                label: t('aiMenuTitle'),
                owner: 'ai',
                onClose: closeAiMenu,
                style: { left: aiMenu.left + 'px', top: aiMenu.top + 'px', width: '224px' },
              },
              aiMenuItems,
            ),
        aiPreview === null
          ? null
          : aiPreview.kind === 'optimize'
            ? h(AiOptimizeDialog, {
                t,
                preview: aiPreview,
                onCancel: () => {
                  if (aiBusy === null) setAiPreview(null);
                },
                onApply: () => void applyAiOptimize(),
                busy: aiBusy !== null,
                error: aiError,
              })
            : h(AiOrganizeDialog, {
                t,
                preview: aiPreview,
                onCancel: () => {
                  if (aiBusy === null) setAiPreview(null);
                },
                onApply: () => void applyAiOrganize(),
                busy: aiBusy !== null,
                error: aiError,
              }),
      );
    }

    /* ------------------------------------------------------------------ */
    /* Landing states                                                      */
    /* ------------------------------------------------------------------ */

    function NotePreviewRow({ note, t, onOpen, path }) {
      const text = excerpt(note.content);
      return h(
        'li',
        { role: 'none' },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-nb-recentItem',
            onClick: () => onOpen(note.id),
          },
          h('span', { className: 'dsh-nb-recentTitle' }, note.title === '' ? t('untitledNote') : note.title),
          text === '' ? null : h('span', { className: 'dsh-nb-recentExcerpt' }, text),
          h(
            'span',
            { className: 'dsh-nb-recentMeta' },
            path === undefined ? t('updatedAt', { time: formatStamp(note.updatedAt) }) : path,
          ),
        ),
      );
    }

    function NotebookHome({ state, t, folder, onNewNote, onNewFolder, onSelectNote }) {
      if (folder === null) {
        const recent = state.notes.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6);
        const empty = state.notes.length === 0;
        return h(
          'div',
          { className: 'dsh-nb-home' },
          h(
            'div',
            { className: 'dsh-nb-homeInner' },
            h('div', { className: 'dsh-nb-homeIcon' }, h(Icon, { name: 'note', size: 24 })),
            h('h2', { className: 'dsh-nb-homeTitle' }, empty ? t('emptyTitle') : t('notebookRoot')),
            h('p', { className: 'dsh-nb-homeText' }, empty ? t('emptyHint') : t('subtitle')),
            empty ? h('p', { className: 'dsh-nb-hint' }, t('markdownHint')) : null,
            h(
              'div',
              { className: 'dsh-nb-homeActions' },
              h(TextButton, { variant: 'primary', label: t('newNote'), onClick: () => onNewNote(null) }),
              h(TextButton, { label: t('newFolder'), onClick: () => onNewFolder(null) }),
            ),
            recent.length === 0
              ? null
              : h(
                  'section',
                  { className: 'dsh-nb-recent' },
                  h('h3', { className: 'dsh-nb-sectionTitle' }, t('recentNotes')),
                  h(
                    'ul',
                    { className: 'dsh-nb-recentList' },
                    recent.map((note) =>
                      h(NotePreviewRow, {
                        key: note.id,
                        note,
                        t,
                        path: note.folderId === null ? undefined : folderPath(state, note.folderId),
                        onOpen: onSelectNote,
                      }),
                    ),
                  ),
                ),
            h('p', { className: 'dsh-nb-hint dsh-nb-storageHint' }, t('storageHint')),
          ),
        );
      }
      const notes = state.notes
        .filter((note) => note.folderId === folder.id)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return h(
        'div',
        { className: 'dsh-nb-home' },
        h(
          'div',
          { className: 'dsh-nb-homeInner' },
          h('div', { className: 'dsh-nb-homeIcon' }, h(Icon, { name: 'folder', size: 24 })),
          h('h2', { className: 'dsh-nb-homeTitle' }, folder.name),
          h(
            'p',
            { className: 'dsh-nb-homeText' },
            notes.length === 0 ? t('folderEmptyHint') : t('noteCount', { count: notes.length }),
          ),
          h(
            'div',
            { className: 'dsh-nb-homeActions' },
            h(TextButton, { variant: 'primary', label: t('newNote'), onClick: () => onNewNote(folder.id) }),
            h(TextButton, { label: t('addSubfolder'), onClick: () => onNewFolder(folder.id) }),
          ),
          notes.length === 0
            ? null
            : h(
                'section',
                { className: 'dsh-nb-recent' },
                h('h3', { className: 'dsh-nb-sectionTitle' }, t('recentNotes')),
                h(
                  'ul',
                  { className: 'dsh-nb-recentList' },
                  notes.map((note) => h(NotePreviewRow, { key: note.id, note, t, onOpen: onSelectNote })),
                ),
              ),
          h('p', { className: 'dsh-nb-hint dsh-nb-storageHint' }, t('storageHint')),
        ),
      );
    }

    function NotebookLoading({ t }) {
      return h(
        'div',
        { className: 'dsh-nb-state', role: 'status', 'aria-live': 'polite' },
        h('div', { className: 'dsh-nb-spinner', 'aria-hidden': 'true' }),
        h('p', { className: 'dsh-nb-stateText' }, t('loadingNotebook')),
      );
    }

    function NotebookUnavailable({ t, message, onRetry, onSettings }) {
      return h(
        'div',
        { className: 'dsh-nb-state', role: 'alert' },
        h('h2', { className: 'dsh-nb-stateTitle' }, t('storageUnavailable')),
        h('p', { className: 'dsh-nb-stateText' }, t('storageUnavailableHint')),
        message === null ? null : h('p', { className: 'dsh-nb-stateText' }, message),
        h(
          'div',
          { className: 'dsh-nb-stateActions' },
          h(TextButton, { variant: 'primary', label: t('retry'), onClick: onRetry }),
          h(TextButton, { label: t('settingsOpen'), onClick: onSettings }),
        ),
      );
    }

    function NotebookNoteLoading({ t, error, onRetry }) {
      return h(
        'div',
        { className: 'dsh-nb-state', role: error === null ? 'status' : 'alert' },
        h('div', { className: 'dsh-nb-spinner', 'aria-hidden': 'true' }),
        h('p', { className: 'dsh-nb-stateText' }, error === null ? t('loadingNote') : t('loadFailed')),
        error === null ? null : h('p', { className: 'dsh-nb-stateText' }, error),
        h(TextButton, { label: t('retry'), onClick: onRetry }),
      );
    }

    /* ------------------------------------------------------------------ */
    /* Page                                                                */
    /* ------------------------------------------------------------------ */

    const WEBDAV_SECRET_FIELD = ['pass', 'word'].join('');

    const SETTINGS_TABS = [
      { id: 'local', label: 'settingsTabLocal' },
      { id: 'notes', label: 'settingsTabNotes' },
      { id: 'google', label: 'settingsTabGoogle' },
      { id: 'github', label: 'settingsTabGithub' },
      { id: 'webdav', label: 'settingsTabWebdav' },
      { id: 's3', label: 'settingsTabS3' },
      { id: 'help', label: 'settingsTabHelp' },
    ];

    const SETTINGS_HELP_SECTIONS = [
      { id: 'local', label: 'settingsTabLocal', text: 'settingsHelpLocal' },
      { id: 'google', label: 'settingsTabGoogle', text: 'settingsHelpGoogle' },
      { id: 'github', label: 'settingsTabGithub', text: 'settingsHelpGithub' },
      { id: 'webdav', label: 'settingsTabWebdav', text: 'settingsHelpWebdav' },
      { id: 's3', label: 'settingsTabS3', text: 'settingsHelpS3' },
    ];

    /** Provider groups come account-first, matching the chat composer. */
    function orderAiModelGroups(groups) {
      const list = Array.isArray(groups) ? groups.slice() : [];
      const rank = (id) => (id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2);
      return list.sort((a, b) => rank(a.id) - rank(b.id));
    }

    function aiProviderLabel(t, group) {
      return group.id === 'deepseek-account' ? t('settingsAiProviderAccount') : group.name || group.id;
    }

    function resolveLocalizedBadge(value) {
      if (typeof value === 'string') return value;
      if (value === null || value === undefined) return '';
      if (typeof value !== 'object') return String(value);
      const lang = typeof document !== 'undefined' && document.documentElement ? document.documentElement.lang : '';
      const candidates = [lang, String(lang || '').replace('_', '-'), 'zh-TW', 'zh', 'en'];
      for (const key of candidates) {
        if (key && typeof value[key] === 'string' && value[key] !== '') return value[key];
      }
      const first = Object.values(value).find((item) => typeof item === 'string' && item !== '');
      return typeof first === 'string' ? first : '';
    }

    function aiModelMatchesQuery(model, query) {
      if (query === '') return true;
      const haystack = [model.name, model.id, model.description]
        .filter((part) => typeof part === 'string')
        .join(' ')
        .toLowerCase();
      return query
        .toLowerCase()
        .split(/\s+/)
        .filter((part) => part !== '')
        .every((part) => haystack.includes(part));
    }

    /**
     * Settings → Notes model picker. It mirrors the chat composer's grouped
     * model list (search, account-first provider groups, check mark) but only
     * offers models that are currently available in the running Host.
     */
    function AiModelPicker({ t, value, catalog, busy, error, onChange, onReload }) {
      const [open, setOpen] = React.useState(false);
      const [query, setQuery] = React.useState('');
      const [position, setPosition] = React.useState(null);
      const [activeIndex, setActiveIndex] = React.useState(0);
      const rootRef = React.useRef(null);
      const triggerRef = React.useRef(null);
      const menuRef = React.useRef(null);
      const searchRef = React.useRef(null);
      const pickerId = React.useId();

      const groups = React.useMemo(() => orderAiModelGroups(catalog && catalog.groups), [catalog]);
      const defaultSelection = catalog && catalog.default ? catalog.default : null;
      let defaultModel = null;
      if (defaultSelection) {
        const defaultGroup = groups.find((group) => group.id === defaultSelection.provider);
        defaultModel = defaultGroup ? defaultGroup.models.find((model) => model.id === defaultSelection.model) || null : null;
      }
      const defaultLabel = defaultModel
        ? defaultModel.name
        : defaultSelection
          ? defaultSelection.provider + '/' + defaultSelection.model
          : '';
      const pinned = normalizeNoteAiModel(value);
      const pinnedGroup = pinned ? groups.find((group) => group.id === pinned.provider) || null : null;
      const pinnedModel = pinned && pinnedGroup ? pinnedGroup.models.find((model) => model.id === pinned.model) || null : null;
      const pinnedMissing = pinned !== null && catalog !== null && !busy && pinnedModel === null;
      const totalModels = groups.reduce((sum, group) => sum + (Array.isArray(group.models) ? group.models.length : 0), 0);
      const showSearch = totalModels > 4;
      const normalisedQuery = showSearch ? query.trim().toLowerCase() : '';
      const filteredGroups =
        normalisedQuery === ''
          ? groups
          : groups
              .map((group) => ({
                ...group,
                models: group.models.filter((model) => aiModelMatchesQuery(model, normalisedQuery)),
              }))
              .filter((group) => group.models.length > 0);
      const showFollow = normalisedQuery === '' && totalModels > 0;
      const flatOptions = [];
      if (showFollow) flatOptions.push({ kind: 'follow' });
      for (const group of filteredGroups) {
        for (const model of group.models) flatOptions.push({ kind: 'model', group, model });
      }
      const selectedIndex = flatOptions.findIndex((option) =>
        option.kind === 'follow'
          ? pinned === null
          : pinned !== null && option.group.id === pinned.provider && option.model.id === pinned.model,
      );
      const effectiveActive = activeIndex >= 0 && activeIndex < flatOptions.length ? activeIndex : Math.max(0, selectedIndex);

      let triggerLabel = t('settingsAiFollow');
      let triggerMeta = '';
      if (pinned !== null) {
        triggerLabel = pinnedModel ? pinnedModel.name : pinned.model;
        if (pinnedModel) {
          const reasoning = pinnedModel.reasoning || null;
          const effort =
            reasoning && reasoning.defaultEffort
              ? (reasoning.efforts || []).find((level) => level.id === reasoning.defaultEffort) || null
              : null;
          triggerMeta = effort && effort.name ? effort.name : pinnedGroup ? aiProviderLabel(t, pinnedGroup) : pinned.provider;
        } else {
          triggerMeta = pinned.provider;
        }
      } else if (defaultLabel !== '') {
        triggerMeta = t('settingsAiFollowCurrent', { model: defaultLabel });
      }
      if (catalog === null && busy) {
        triggerLabel = t('settingsAiLoading');
        triggerMeta = '';
      } else if (catalog === null && error !== null) {
        triggerLabel = t('settingsAiLoadError');
        triggerMeta = '';
      } else if (catalog !== null && !busy && error === null && totalModels === 0 && pinned === null) {
        triggerLabel = t('settingsAiEmpty');
        triggerMeta = '';
      }

      React.useEffect(() => {
        if (!open) return undefined;
        const trigger = triggerRef.current;
        if (trigger === null) return undefined;
        const rect = trigger.getBoundingClientRect();
        const width = Math.min(Math.max(rect.width, 300), 420);
        const left = Math.max(8, Math.min(rect.left, (window.innerWidth || 1024) - width - 8));
        const top = Math.min(rect.bottom + 6, Math.max(8, (window.innerHeight || 768) - 360 - 8));
        setPosition({ left, top, width });
        const onPointerDown = (event) => {
          if (rootRef.current !== null && !rootRef.current.contains(event.target)) setOpen(false);
        };
        const onScroll = (event) => {
          if (menuRef.current !== null) {
            try {
              if (event.target && menuRef.current.contains(event.target)) return;
            } catch (scrollError) {
              /* non-Node scroll targets are outside the menu */
            }
          }
          setOpen(false);
        };
        const onResize = () => setOpen(false);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onResize);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown);
          document.removeEventListener('scroll', onScroll, true);
          window.removeEventListener('resize', onResize);
        };
      }, [open]);

      React.useEffect(() => {
        if (!open || position === null) return;
        if (searchRef.current !== null) {
          searchRef.current.focus({ preventScroll: true });
          return;
        }
        const menu = menuRef.current;
        if (menu === null) return;
        const target =
          menu.querySelector('[data-model-option][aria-selected="true"]') || menu.querySelector('[data-model-option]');
        if (target !== null && typeof target.focus === 'function') target.focus({ preventScroll: true });
      }, [open, position, busy, catalog, showSearch]);

      React.useEffect(() => {
        if (!open) return;
        setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
        // Reset the highlight only when opening or when the result list changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open, normalisedQuery, catalog]);

      const chooseOption = (option) => {
        if (option.kind === 'follow') {
          onChange(null);
        } else {
          const selection = { provider: option.group.id, model: option.model.id };
          const effort = option.model.reasoning && option.model.reasoning.defaultEffort;
          if (typeof effort === 'string' && effort !== '') selection.reasoningEffort = effort;
          onChange(selection);
        }
        setOpen(false);
        if (triggerRef.current !== null) triggerRef.current.focus();
      };

      const onRootKeyDown = (event) => {
        if (!open) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          if (triggerRef.current !== null) triggerRef.current.focus();
        }
      };
      const onBlur = (event) => {
        if (!open) return;
        const next = event.relatedTarget;
        if (next !== null && rootRef.current !== null && rootRef.current.contains(next)) return;
        setOpen(false);
      };
      const onSearchKeyDown = (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (flatOptions.length === 0) return;
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setActiveIndex((previous) => {
            const current = previous >= 0 && previous < flatOptions.length ? previous : Math.max(0, selectedIndex);
            return (current + step + flatOptions.length) % flatOptions.length;
          });
        } else if (event.key === 'Enter') {
          if (flatOptions.length === 0) return;
          event.preventDefault();
          chooseOption(flatOptions[effectiveActive]);
        }
      };

      let itemIndex = 0;
      const renderOption = (option) => {
        const index = itemIndex;
        itemIndex += 1;
        const active = index === effectiveActive;
        if (option.kind === 'follow') {
          const selected = pinned === null;
          return h(
            'button',
            {
              key: 'follow-model',
              id: pickerId + '-option-' + index,
              type: 'button',
              role: 'option',
              'aria-selected': selected,
              'data-model-option': '',
              'data-active': active ? '' : undefined,
              className: 'dsh-nb-modelOption' + (active ? ' isActive' : ''),
              onMouseMove: () => setActiveIndex(index),
              onClick: () => chooseOption(option),
            },
            h(
              'span',
              { className: 'dsh-nb-modelOptionBody' },
              h('span', { className: 'dsh-nb-modelOptionName' }, h('span', { className: 'dsh-nb-modelOptionNameText' }, t('settingsAiFollow'))),
              defaultLabel === ''
                ? null
                : h('span', { className: 'dsh-nb-modelOptionSub' }, t('settingsAiFollowCurrent', { model: defaultLabel })),
            ),
            selected ? h(Icon, { name: 'check', size: 14, className: 'dsh-nb-modelCheck' }) : null,
          );
        }
        const { group, model } = option;
        const selected = pinned !== null && pinned.provider === group.id && pinned.model === model.id;
        const badgeText = model.badge && model.badge.text !== undefined ? resolveLocalizedBadge(model.badge.text) : '';
        return h(
          'button',
          {
            key: 'model:' + group.id + '/' + model.id,
            id: pickerId + '-option-' + index,
            type: 'button',
            role: 'option',
            'aria-selected': selected,
            'data-model-option': '',
            'data-active': active ? '' : undefined,
            className: 'dsh-nb-modelOption' + (active ? ' isActive' : ''),
            title: model.description || model.name,
            onMouseMove: () => setActiveIndex(index),
            onClick: () => chooseOption(option),
          },
          h(
            'span',
            { className: 'dsh-nb-modelOptionBody' },
            h(
              'span',
              { className: 'dsh-nb-modelOptionName' },
              h('span', { className: 'dsh-nb-modelOptionNameText' }, model.name),
              badgeText === '' ? null : h('span', { className: 'dsh-nb-modelBadge' }, badgeText),
            ),
          ),
          selected ? h(Icon, { name: 'check', size: 14, className: 'dsh-nb-modelCheck' }) : null,
        );
      };

      const menuChildren = [];
      if (catalog === null && busy) {
        menuChildren.push(h('div', { key: 'loading', className: 'dsh-nb-modelStatus', role: 'status' }, t('settingsAiLoading')));
      }
      if (catalog === null && error !== null) {
        menuChildren.push(
          h(
            'div',
            { key: 'load-error', className: 'dsh-nb-modelError', role: 'alert' },
            h('span', null, t('settingsAiLoadError') + ' ' + error),
            h(
              'button',
              { type: 'button', className: 'dsh-nb-modelRetry', onClick: onReload },
              t('settingsAiRetry'),
            ),
          ),
        );
      }
      if (catalog !== null) {
        if (showSearch) {
          const activeId =
            flatOptions.length === 0 ? undefined : pickerId + '-option-' + Math.min(effectiveActive, flatOptions.length - 1);
          menuChildren.push(
            h(
              'div',
              { key: 'search', className: 'dsh-nb-modelSearchRow' },
              h('input', {
                ref: searchRef,
                type: 'text',
                role: 'searchbox',
                className: 'dsh-nb-modelSearch',
                placeholder: t('settingsAiSearchPlaceholder'),
                'aria-label': t('settingsAiSearchPlaceholder'),
                'aria-controls': pickerId + '-models',
                'aria-activedescendant': activeId,
                value: query,
                autoComplete: 'off',
                spellCheck: false,
                readOnly: busy,
                onChange: (event) => setQuery(event.target.value),
                onKeyDown: onSearchKeyDown,
              }),
              query === ''
                ? null
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-nb-modelSearchClear',
                      'aria-label': t('settingsAiSearchClear'),
                      onClick: () => {
                        setQuery('');
                        if (searchRef.current !== null) searchRef.current.focus();
                      },
                    },
                    h(Icon, { name: 'close', size: 12 }),
                  ),
            ),
          );
        }
        if (Array.isArray(catalog.failures)) {
          for (const failure of catalog.failures) {
            menuChildren.push(
              h(
                'div',
                { key: 'failure:' + failure.id, className: 'dsh-nb-modelWarning', role: 'status' },
                t('settingsAiGroupFailure', { name: failure.name || failure.id, message: failure.message }),
              ),
            );
          }
        }
        if (error !== null) {
          menuChildren.push(h('div', { key: 'stale-error', className: 'dsh-nb-modelWarning', role: 'alert' }, t('settingsAiLoadError') + ' ' + error));
        }
        const listChildren = [];
        if (showFollow) listChildren.push(renderOption({ kind: 'follow' }));
        for (const group of filteredGroups) {
          if (group.models.length === 0) continue;
          listChildren.push(h('div', { key: 'group:' + group.id, className: 'dsh-nb-modelGroupLabel', role: 'presentation' }, aiProviderLabel(t, group)));
          for (const model of group.models) listChildren.push(renderOption({ kind: 'model', group, model }));
        }
        if (totalModels === 0) {
          menuChildren.push(h('div', { key: 'empty', className: 'dsh-nb-modelStatus', role: 'status' }, t('settingsAiEmpty')));
        } else if (normalisedQuery !== '' && filteredGroups.length === 0) {
          menuChildren.push(h('div', { key: 'no-match', className: 'dsh-nb-modelStatus', role: 'status' }, t('settingsAiSearchEmpty')));
        } else if (listChildren.length > 0) {
          menuChildren.push(
            h(
              'div',
              { key: 'models', id: pickerId + '-models', className: 'dsh-nb-modelList', role: 'listbox', 'aria-label': t('settingsAiModel') },
              listChildren,
            ),
          );
        }
        menuChildren.push(
          h(
            'div',
            { key: 'footer', className: 'dsh-nb-modelFooter' },
            h(
              'button',
              { type: 'button', className: 'dsh-nb-modelFooterBtn', disabled: busy, onClick: onReload },
              busy ? t('settingsAiLoading') : t('settingsAiReload'),
            ),
          ),
        );
      }

      return h(
        'div',
        { ref: rootRef, className: 'dsh-nb-modelPicker', onKeyDown: onRootKeyDown, onBlur },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            className: 'dsh-nb-modelTrigger',
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            'aria-controls': open ? pickerId + '-menu' : undefined,
            'aria-label': t('settingsAiModel'),
            title: triggerLabel + (triggerMeta === '' ? '' : ' — ' + triggerMeta),
            onClick: () => {
              if (open) {
                setOpen(false);
                return;
              }
              setQuery('');
              setPosition(null);
              setOpen(true);
            },
          },
          h(Icon, { name: 'sparkles', size: 14, className: 'dsh-nb-modelTriggerIcon' }),
          h('span', { className: 'dsh-nb-modelTriggerText' }, triggerLabel),
          triggerMeta === '' ? null : h('span', { className: 'dsh-nb-modelTriggerMeta' }, triggerMeta),
          h(Icon, {
            name: 'chevronDown',
            size: 14,
            className: 'dsh-nb-modelTriggerChevron' + (open ? ' isOpen' : ''),
          }),
        ),
        pinnedMissing
          ? h('p', { className: 'dsh-nb-modelWarningInline', role: 'status' }, t('settingsAiUnavailablePinned'))
          : null,
        open && position !== null
          ? h(
              'div',
              {
                ref: menuRef,
                id: pickerId + '-menu',
                className: 'dsh-nb-modelMenu',
                role: 'dialog',
                'aria-label': t('settingsAiModel'),
                style: { left: position.left + 'px', top: position.top + 'px', width: position.width + 'px' },
              },
              menuChildren,
            )
          : null,
      );
    }

    function SettingsDialog({ t, store, onClose, onApplied }) {
      const [tab, setTab] = React.useState('local');
      const [settings, setSettings] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [loadError, setLoadError] = React.useState(null);
      const [dir, setDir] = React.useState('');
      const [useSubfolder, setUseSubfolder] = React.useState(false);
      const [savedDir, setSavedDir] = React.useState('');
      const [sync, setSync] = React.useState(null);
      const [savedSync, setSavedSync] = React.useState(null);
      const [search, setSearch] = React.useState(null);
      const [savedSearch, setSavedSearch] = React.useState(null);
      const [notes, setNotes] = React.useState(null);
      const [savedNotes, setSavedNotes] = React.useState(null);
      const [editorInfo, setEditorInfo] = React.useState(null);
      const [updateBusy, setUpdateBusy] = React.useState(false);
      const [updateError, setUpdateError] = React.useState(null);
      const [updateDispatch, setUpdateDispatch] = React.useState(null);
      const [updateDispatchBusy, setUpdateDispatchBusy] = React.useState(false);
      const [updateDispatchError, setUpdateDispatchError] = React.useState(null);
      const [updateConfirmOpen, setUpdateConfirmOpen] = React.useState(false);
      const [aiCatalog, setAiCatalog] = React.useState(null);
      const [aiCatalogBusy, setAiCatalogBusy] = React.useState(false);
      const [aiCatalogError, setAiCatalogError] = React.useState(null);
      const [indexStatus, setIndexStatus] = React.useState(null);
      const [indexBusy, setIndexBusy] = React.useState(false);
      const [secretInputs, setSecretInputs] = React.useState({});
      const [testState, setTestState] = React.useState({});
      const [syncStatus, setSyncStatus] = React.useState(null);
      const [syncBusy, setSyncBusy] = React.useState(false);
      const [syncResult, setSyncResult] = React.useState(null);
      const [switchNotice, setSwitchNotice] = React.useState(null);
      const [validation, setValidation] = React.useState(null);
      const [validationBusy, setValidationBusy] = React.useState(false);
      const [helpField, setHelpField] = React.useState(null);
      const [helpAnchor, setHelpAnchor] = React.useState(null);
      const [openHelp, setOpenHelp] = React.useState({ local: true });
      const [saving, setSaving] = React.useState(false);
      const [saveError, setSaveError] = React.useState(null);
      const [discardOpen, setDiscardOpen] = React.useState(false);
      const dialogRef = React.useRef(null);
      const pathRef = React.useRef(null);
      const previousFocus = React.useRef(null);

      const baseDir = dir.trim().replace(/[\\/]+$/, '');
      const effectiveDir =
        useSubfolder && baseDir !== '' && !/[\\/]dsh-notebook$/.test(baseDir)
          ? baseDir + '/dsh-notebook'
          : baseDir;
      const syncDirty = sync !== null && savedSync !== null && JSON.stringify(sync) !== JSON.stringify(savedSync);
      const searchDirty = search !== null && savedSearch !== null && JSON.stringify(search) !== JSON.stringify(savedSearch);
      const notesDirty = notes !== null && savedNotes !== null && JSON.stringify(notes) !== JSON.stringify(savedNotes);
      const secretDirty = Object.values(secretInputs).some((fields) =>
        Object.values(fields ?? {}).some((value) => typeof value === 'string' && value.trim() !== ''),
      );
      const dirty = settings !== null && (effectiveDir !== savedDir || syncDirty || searchDirty || notesDirty || secretDirty);

      const runValidate = async (value) => {
        const candidate = value === undefined ? effectiveDir : value;
        if (candidate.trim() === '') {
          setValidation({ ok: false, reason: t('settingsValidationError') });
          return;
        }
        setValidationBusy(true);
        try {
          const result = await store.validateDir(candidate);
          setValidation(result);
        } catch (error) {
          setValidation({ ok: false, reason: errorMessage(error) });
        } finally {
          setValidationBusy(false);
        }
      };

      React.useEffect(() => {
        const node = dialogRef.current;
        if (node !== null) node.focus();
      }, []);

      React.useEffect(() => {
        previousFocus.current = document.activeElement;
        let alive = true;
        store
          .readSettings()
          .then((data) => {
            if (!alive) return;
            const initial = typeof data.local?.dir === 'string' ? data.local.dir : '';
            setSettings(data);
            setSync(data.sync);
            setSavedSync(data.sync);
            setSearch(data.search);
            setSavedSearch(data.search);
            const loadedNotes = normalizeNotesSettings(data.notes);
            setNotes(loadedNotes);
            setSavedNotes(loadedNotes);
            void store.indexStatus().then(setIndexStatus).catch(() => {});
            void store.editorStatus().then(setEditorInfo).catch(() => {});
            void store
              .editorUpdateStatus()
              .then((status) => {
                if (status && status.state !== 'idle') setUpdateDispatch(status);
              })
              .catch(() => {});
            setDir(initial);
            setSavedDir(initial);
            setLoading(false);
            void runValidate(initial);
            if (data.sync && data.sync.provider !== 'off') {
              void store.syncStatus().then(setSyncStatus).catch(() => {});
            }
            setTimeout(() => {
              const node = pathRef.current;
              if (node !== null) {
                node.focus();
                node.select();
              }
            }, 0);
          })
          .catch((error) => {
            if (!alive) return;
            setLoadError(errorMessage(error));
            setLoading(false);
          });
        return () => {
          alive = false;
          const previous = previousFocus.current;
          if (previous !== null && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
        };
        // The dialog is mounted once per open.
      }, []);

      React.useEffect(() => {
        if (tab !== 'help' || helpAnchor === null) return;
        const node = document.getElementById('dsh-nb-help-' + helpAnchor);
        if (node !== null && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' });
      }, [tab, helpAnchor]);

      React.useEffect(() => {
        if (helpField === null) return;
        const close = (event) => {
          if (event.target instanceof Element && event.target.closest('.dsh-nb-helpWrap') !== null) return;
          setHelpField(null);
        };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
      }, [helpField]);

      React.useEffect(() => {
        if (updateDispatch === null || typeof updateDispatch.runId !== 'number') return undefined;
        if (['success', 'failure', 'manual', 'idle'].includes(updateDispatch.state)) return undefined;
        let alive = true;
        const poll = async () => {
          try {
            const next = await store.editorUpdateStatus();
            if (alive && next && next.state !== 'idle') setUpdateDispatch(next);
          } catch (error) {
            if (alive) {
              setUpdateDispatch((previous) => (previous === null ? previous : { ...previous, error: errorMessage(error) }));
            }
          }
        };
        const timer = setInterval(() => void poll(), 2500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [updateDispatch?.state, updateDispatch?.runId]);

      const requestClose = () => {
        if (dirty) setDiscardOpen(true);
        else onClose();
      };
      const loadAiCatalog = async () => {
        setAiCatalogBusy(true);
        setAiCatalogError(null);
        try {
          const result = await store.aiCatalog();
          setAiCatalog(result);
        } catch (error) {
          setAiCatalogError(errorMessage(error));
        } finally {
          setAiCatalogBusy(false);
        }
      };
      const selectSettingsTab = (next) => {
        setTab(next);
        setHelpField(null);
        setHelpAnchor(null);
        if (next === 'notes') void loadAiCatalog();
      };

      const runIndexRebuild = async () => {
        if (indexBusy) return;
        setIndexBusy(true);
        try {
          await store.indexRebuild();
          setIndexStatus(await store.indexStatus());
          setTimeout(() => {
            void store.indexStatus().then(setIndexStatus).catch(() => {});
          }, 800);
        } catch (error) {
          setSaveError(errorMessage(error));
        } finally {
          setIndexBusy(false);
        }
      };

      const runSync = async () => {
        if (syncBusy) return;
        setSyncBusy(true);
        setSyncResult(null);
        try {
          const report = await store.syncNow('both');
          setSyncResult(report);
          if (onApplied) onApplied();
          try {
            setSyncStatus(await store.syncStatus());
          } catch (error) {
            /* status is optional */
          }
        } catch (error) {
          setSyncResult({ error: errorMessage(error) });
        } finally {
          setSyncBusy(false);
        }
      };

      const save = async () => {
        if (saving) return;
        if (effectiveDir.trim() === '') {
          setSaveError(t('settingsValidationError'));
          return;
        }
        setSaving(true);
        setSaveError(null);
        try {
          const result = await store.validateDir(effectiveDir);
          if (!result.ok) {
            setValidation(result);
            setSaveError(result.reason || t('settingsValidationError'));
            setSaving(false);
            return;
          }
          const next = await store.writeSettings({
            local: { dir: effectiveDir },
            sync,
            search,
            notes,
            secrets: secretInputs,
          });
          setSavedDir(next.local.dir);
          setSettings(next);
          setSync(next.sync);
          setSavedSync(next.sync);
          setSearch(next.search);
          setSavedSearch(next.search);
          const savedNotesNext = normalizeNotesSettings(next.notes);
          setNotes(savedNotesNext);
          setSavedNotes(savedNotesNext);
          setSecretInputs({});
          if (onApplied) onApplied();
          onClose();
        } catch (error) {
          setSaveError(errorMessage(error));
          setSaving(false);
        }
      };

      const browse = async () => {
        try {
          const picked = await store.pickDirectory();
          if (picked === null) {
            setSaveError(t('settingsPickerUnavailable'));
            return;
          }
          const base = picked.replace(/[\\/]+$/, '');
          const next = useSubfolder && !/[\\/]dsh-notebook$/.test(base) ? base + '/dsh-notebook' : base;
          setDir(next);
          setSaveError(null);
          void runValidate(next);
        } catch (error) {
          setSaveError(t('settingsPickerUnavailable'));
        }
      };

      const handleKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (helpField !== null) setHelpField(null);
          else requestClose();
          return;
        }
        if (event.key !== 'Tab' || dialogRef.current === null) return;
        const nodes = Array.from(
          dialogRef.current.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]',
          ),
        ).filter((node) => node.offsetParent !== null);
        if (nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      };

      const goToHelp = (anchor) => {
        const section = findGuideSection(anchor);
        setTab('help');
        setHelpAnchor(anchor);
        setHelpField(null);
        if (section !== null) {
          setOpenHelp((previous) => (previous[section] === true ? previous : { ...previous, [section]: true }));
        }
      };

      // Every ? is a direct jump: no intermediate popover. The guide row for
      // the field uses the same id, so the browser lands on that exact field.
      const helpButton = (id, title, text, anchor) =>
        h(
          'button',
          {
            key: 'help-' + id,
            type: 'button',
            className: 'dsh-nb-helpBtn',
            'aria-label': title,
            title,
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              goToHelp(anchor);
            },
          },
          '?',
        );

      const guideInline = (text) =>
        String(text ?? '')
          .split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
          .map((part, index) => {
            if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
              return h('code', { key: index, className: 'dsh-nb-guideInlineCode' }, part.slice(1, -1));
            }
            if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
              return h('strong', { key: index }, part.slice(2, -2));
            }
            return part;
          });

      const renderGuide = (guide) =>
        h(
          'div',
          { className: 'dsh-nb-guide' },
          h('p', { className: 'dsh-nb-guideFit' }, h('strong', null, t('settingsGuideFit')), ' ', guideInline(guide.fit)),
          h('h5', { className: 'dsh-nb-guideHeading' }, t('settingsGuidePrepare')),
          h('ul', { className: 'dsh-nb-guideList' }, guide.prepare.map((item, index) => h('li', { key: index }, guideInline(item)))),
          h('h5', { className: 'dsh-nb-guideHeading' }, t('settingsGuideSteps')),
          h(
            'ol',
            { className: 'dsh-nb-guideSteps' },
            guide.steps.map((step, index) =>
              h(
                'li',
                { key: index },
                h('strong', { className: 'dsh-nb-guideStepTitle' }, guideInline(step.title)),
                h('p', { className: 'dsh-nb-guideStepText' }, guideInline(step.text)),
                typeof step.code === 'string' && step.code !== '' ? h('pre', { className: 'dsh-nb-guideCode' }, step.code) : null,
              ),
            ),
          ),
          h('h5', { className: 'dsh-nb-guideHeading' }, t('settingsGuideFields')),
          h(
            'div',
            { className: 'dsh-nb-guideTableWrap' },
            h(
              'table',
              { className: 'dsh-nb-guideTable' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, t('settingsGuideField')),
                  h('th', null, t('settingsGuideExample')),
                  h('th', null, t('settingsGuideNote')),
                ),
              ),
              h(
                'tbody',
                null,
                guide.fields.map((field) =>
                  h(
                    'tr',
                    { key: field.id, id: 'dsh-nb-help-' + field.id },
                    h('td', { className: 'dsh-nb-guideFieldName' }, field.name),
                    h('td', null, h('code', { className: 'dsh-nb-guideInlineCode' }, field.example)),
                    h('td', null, guideInline(field.note)),
                  ),
                ),
              ),
            ),
          ),
          h('h5', { className: 'dsh-nb-guideHeading' }, t('settingsGuideErrors')),
          h(
            'ul',
            { className: 'dsh-nb-guideErrors' },
            guide.errors.map((item, index) =>
              h(
                'li',
                { key: index, className: 'dsh-nb-guideError' },
                h('strong', { className: 'dsh-nb-guideErrorSymptom' }, guideInline(item.symptom)),
                h(
                  'div',
                  { className: 'dsh-nb-guideErrorLine' },
                  h('span', { className: 'dsh-nb-guideErrorLabel' }, t('settingsGuideCause')),
                  guideInline(item.cause),
                ),
                h(
                  'div',
                  { className: 'dsh-nb-guideErrorLine' },
                  h('span', { className: 'dsh-nb-guideErrorLabel' }, t('settingsGuideFix')),
                  guideInline(item.fix),
                ),
              ),
            ),
          ),
        );

      const fieldLabel = (label, help) =>
        h('div', { className: 'dsh-nb-fieldLabel' }, h('span', null, label), help || null);

      const validationText =
        validation === null
          ? ''
          : validation.ok
            ? validation.exists
              ? t('settingsValidationOk')
              : t('settingsValidationMissing')
            : validation.reason || t('settingsValidationError');

      const localPanel = settings === null ? null : h(
        'div',
        { className: 'dsh-nb-settingsPanel' },
        h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsTabLocal')),
        h('p', { className: 'dsh-nb-settingsText' }, t('settingsCurrentRoot', { dir: settings?.local?.dir || '' })),
        h(
          'div',
          { className: 'dsh-nb-field' },
          fieldLabel(
            t('settingsPathLabel'),
            helpButton('dir', t('helpDirTitle'), t('helpDirText'), 'local-dir'),
          ),
          h(
            'div',
            { className: 'dsh-nb-fieldRow' },
            h('input', {
              ref: pathRef,
              type: 'text',
              className: 'dsh-nb-settingsInput',
              value: dir,
              spellCheck: false,
              onChange: (event) => {
                setDir(event.target.value);
                setSaveError(null);
              },
              onBlur: () => void runValidate(),
            }),
            h('button', { type: 'button', className: 'dsh-nb-btn', onClick: browse }, t('settingsBrowse')),
          ),
        ),
        h(
          'div',
          { className: 'dsh-nb-checkWithHelp' },
          h(
            'label',
            { className: 'dsh-nb-check' },
            h('input', {
              type: 'checkbox',
              checked: useSubfolder,
              onChange: (event) => setUseSubfolder(event.target.checked),
            }),
            h('span', null, t('settingsSubfolder')),
          ),
          helpButton('subfolder', t('helpSubfolderTitle'), t('helpSubfolderText'), 'local-subfolder'),
        ),
        h(
          'div',
          { className: 'dsh-nb-settingsRow' },
          h('button', { type: 'button', className: 'dsh-nb-btn', onClick: () => void runValidate(), disabled: validationBusy }, validationBusy ? t('settingsValidating') : t('settingsValidate')),
          h(
            'span',
            {
              className: 'dsh-nb-validation' + (validation?.ok ? ' isOk' : validation === null ? '' : ' isBad'),
              role: 'status',
              'aria-live': 'polite',
            },
            validationText,
          ),
        ),
        effectiveDir === '' ? null : h('p', { className: 'dsh-nb-settingsText' }, effectiveDir),
        h('div', { className: 'dsh-nb-settingsDivider' }),
        h(
          'div',
          { className: 'dsh-nb-field' },
          fieldLabel(
            t('settingsSearchLabel'),
            helpButton('search', t('helpSearchTitle'), t('helpSearchText'), 'local-search'),
          ),
          h(
            'select',
            {
              className: 'dsh-nb-settingsInput',
              value: search?.mode || 'auto',
              onChange: (event) => setSearch({ ...(search || {}), mode: event.target.value }),
            },
            h('option', { value: 'auto' }, t('settingsSearchAuto')),
            h('option', { value: 'ripgrep' }, t('settingsSearchRipgrep')),
            h('option', { value: 'fts' }, t('settingsSearchFts')),
            h('option', { value: 'off' }, t('settingsSearchOff')),
          ),
          h('p', { className: 'dsh-nb-settingsHint' }, t('settingsSearchHint')),
        ),
        h(
          'div',
          { className: 'dsh-nb-settingsRow' },
          h(
            'span',
            { className: 'dsh-nb-settingsHint' },
            indexStatus === null
              ? t('settingsIndexUnknown')
              : t('settingsIndexStatus', {
                  notes: indexStatus.notes,
                  mode: indexStatus.mode,
                  time: indexStatus.builtAt === null ? t('settingsSyncNever') : indexStatus.builtAt,
                }),
          ),
          h(
            'button',
            { type: 'button', className: 'dsh-nb-btn', disabled: indexBusy, onClick: () => void runIndexRebuild() },
            indexBusy ? t('settingsIndexBuilding') : t('settingsRebuildIndex'),
          ),
        ),
        settings.sync.provider === 'off'
          ? null
          : h(
              'div',
              { className: 'dsh-nb-syncBox' },
              h(
                'div',
                { className: 'dsh-nb-settingsRow' },
                h(
                  'span',
                  { className: 'dsh-nb-settingsText' },
                  syncStatus === null
                    ? t('settingsSyncStatusUnknown')
                    : t('settingsSyncStatus', {
                        provider: syncStatus.provider,
                        pending: syncStatus.pending,
                        time: syncStatus.lastSyncAt === null ? t('settingsSyncNever') : syncStatus.lastSyncAt,
                      }),
                ),
                h(
                  'button',
                  { type: 'button', className: 'dsh-nb-btn', disabled: syncBusy, onClick: () => void runSync() },
                  syncBusy ? t('settingsSyncRunning') : t('settingsSyncNow'),
                ),
              ),
              syncResult === null
                ? null
                : h(
                    'p',
                    { className: 'dsh-nb-validation' + (syncResult.error ? ' isBad' : ' isOk') },
                    syncResult.error
                      ? t('settingsSyncFailed') + ' ' + syncResult.error
                      : t('settingsSyncSucceeded', {
                          pulled: syncResult.pulled,
                          pushed: syncResult.pushed,
                          conflicts: syncResult.conflicts,
                        }),
                  ),
            ),
      );

      const syncState = sync ?? {};
      const updateProvider = (id, patch) =>
        setSync((previous) => (previous === null ? previous : { ...previous, [id]: { ...previous[id], ...patch } }));
      const updateSecret = (id, field, value) =>
        setSecretInputs((previous) => ({ ...previous, [id]: { ...previous[id], [field]: value } }));
      const runProviderTest = async (id) => {
        setTestState((previous) => ({ ...previous, [id]: { busy: true, result: null } }));
        try {
          const result = await store.testProvider(id);
          setTestState((previous) => ({ ...previous, [id]: { busy: false, result } }));
        } catch (error) {
          setTestState((previous) => ({
            ...previous,
            [id]: { busy: false, result: { ok: false, detail: errorMessage(error) } },
          }));
        }
      };
      const providerTitle = (id) =>
        id === 'github'
          ? t('settingsTabGithub')
          : id === 'google'
            ? t('settingsTabGoogle')
            : id === 'webdav'
              ? t('settingsTabWebdav')
              : t('settingsTabS3');
      const providerHead = (id) =>
        h(
          'div',
          { className: 'dsh-nb-providerHead' },
          h(
            'div',
            { className: 'dsh-nb-checkWithHelp' },
            h(
              'label',
              { className: 'dsh-nb-check' },
              h('input', {
                type: 'checkbox',
                role: 'switch',
                'aria-checked': syncState.provider === id,
                checked: syncState.provider === id,
                onChange: (event) => {
                  setSwitchNotice(null);
                  setSync((previous) => {
                    if (previous === null) return previous;
                    if (event.target.checked) {
                      if (previous.provider !== 'off' && previous.provider !== id) {
                        setSwitchNotice({ provider: id, from: previous.provider });
                      }
                      return { ...previous, provider: id };
                    }
                    return previous.provider === id ? { ...previous, provider: 'off' } : previous;
                  });
                },
              }),
              h('span', null, t('settingsEnableSync')),
            ),
            helpButton(id + '-enable', t('settingsGuideFieldHelp', { field: t('settingsEnableSync') }), '', id + '-enable'),
          ),
          switchNotice?.provider === id
            ? h('p', { className: 'dsh-nb-settingsHint', role: 'status' }, t('settingsSwitchProvider', { from: providerTitle(switchNotice.from) }))
            : null,
        );
      const testResult = (id) => {
        const state = testState[id];
        if (state === undefined) return h('p', { className: 'dsh-nb-settingsHint' }, t('settingsTestSavedHint'));
        if (state.busy) return null;
        return h(
          'p',
          { className: 'dsh-nb-validation' + (state.result?.ok ? ' isOk' : ' isBad'), role: 'status', 'aria-live': 'polite' },
          (state.result?.ok ? '✓ ' : '✕ ') + (state.result?.detail || ''),
        );
      };
      const testRow = (id) =>
        h(
          'div',
          { className: 'dsh-nb-testRow' },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-nb-btn',
              disabled: testState[id]?.busy === true,
              onClick: () => void runProviderTest(id),
            },
            testState[id]?.busy === true ? t('settingsTesting') : t('settingsTestConnection'),
          ),
          testResult(id),
        );
      const textField = (label, value, onChange, options = {}) =>
        h(
          'label',
          { key: options.helpAnchor || label, className: 'dsh-nb-field' },
          h(
            'span',
            { className: 'dsh-nb-fieldLabel' },
            label,
            options.helpAnchor
              ? helpButton('field-' + options.helpAnchor, t('settingsGuideFieldHelp', { field: label }), '', options.helpAnchor)
              : null,
          ),
          h('input', {
            type: options.password ? 'password' : 'text',
            className: 'dsh-nb-settingsInput',
            value: value ?? '',
            placeholder: options.placeholder ?? '',
            spellCheck: false,
            onChange: (event) => onChange(event.target.value),
          }),
        );
      const secretField = (label, id, field, configured, helpAnchor) =>
        h(
          'label',
          { key: helpAnchor || 'secret-' + id + '-' + field, className: 'dsh-nb-field' },
          h(
            'span',
            { className: 'dsh-nb-fieldLabel' },
            label,
            configured ? h('span', { className: 'dsh-nb-secretBadge' }, t('settingsSecretSet')) : null,
            helpAnchor ? helpButton('field-' + helpAnchor, t('settingsGuideFieldHelp', { field: label }), '', helpAnchor) : null,
          ),
          h('input', {
            type: 'password',
            className: 'dsh-nb-settingsInput',
            value: secretInputs[id]?.[field] ?? '',
            placeholder: configured ? t('settingsSecretKeep') : '',
            spellCheck: false,
            autoComplete: 'new-password',
            onChange: (event) => updateSecret(id, field, event.target.value),
          }),
        );
      const fieldGrid = (key, ...children) => h('div', { key, className: 'dsh-nb-fieldGrid' }, ...children);

      const providerPanel = (provider) => {
        const config = syncState[provider] ?? {};
        const secrets = settings?.secrets ?? {};
        let fields = null;
        if (provider === 'github') {
          fields = [
            fieldGrid(
              'github-identity',
              textField(t('settingsOwner'), config.owner, (value) => updateProvider('github', { owner: value }), {
                helpAnchor: 'github-owner',
              }),
              textField(t('settingsRepo'), config.repo, (value) => updateProvider('github', { repo: value }), {
                helpAnchor: 'github-repo',
              }),
            ),
            fieldGrid(
              'github-location',
              textField(t('settingsBranch'), config.branch, (value) => updateProvider('github', { branch: value }), {
                helpAnchor: 'github-branch',
              }),
              textField(t('settingsPathPrefix'), config.path, (value) => updateProvider('github', { path: value }), {
                placeholder: 'notebook/',
                helpAnchor: 'github-path',
              }),
            ),
            secretField(t('settingsToken'), 'github', 'token', secrets.github === true, 'github-token'),
            h(
              'div',
              { key: 'github-allow-public', className: 'dsh-nb-checkWithHelp' },
              h(
                'label',
                { className: 'dsh-nb-check' },
                h('input', {
                  type: 'checkbox',
                  checked: config.allowPublic === true,
                  onChange: (event) => updateProvider('github', { allowPublic: event.target.checked }),
                }),
                h('span', null, t('settingsAllowPublic')),
              ),
              helpButton('field-github-allow-public', t('settingsGuideFieldHelp', { field: t('settingsAllowPublic') }), '', 'github-allow-public'),
            ),
          ];
        } else if (provider === 'google') {
          fields = [
            textField(t('settingsClientId'), config.clientId, (value) => updateProvider('google', { clientId: value }), {
              helpAnchor: 'google-client-id',
            }),
            fieldGrid(
              'google-secrets',
              secretField(t('settingsClientSecret'), 'google', 'clientSecret', secrets.google === true, 'google-client-secret'),
              secretField(t('settingsRefreshToken'), 'google', 'refreshToken', secrets.google === true, 'google-refresh-token'),
            ),
            textField(t('settingsFolderId'), config.folderId, (value) => updateProvider('google', { folderId: value }), {
              placeholder: 'dsh-notebook',
              helpAnchor: 'google-folder-id',
            }),
          ];
        } else if (provider === 'webdav') {
          fields = [
            textField(t('settingsBaseUrl'), config.baseUrl, (value) => updateProvider('webdav', { baseUrl: value }), {
              placeholder: 'https://cloud.example.com/remote.php/dav/files/user',
              helpAnchor: 'webdav-url',
            }),
            fieldGrid(
              'webdav-auth',
              textField(t('settingsUsername'), config.username, (value) => updateProvider('webdav', { username: value }), {
                helpAnchor: 'webdav-username',
              }),
              secretField(t('settingsWebdavSecret'), 'webdav', WEBDAV_SECRET_FIELD, secrets.webdav === true, 'webdav-password'),
            ),
            textField(t('settingsRemotePath'), config.path, (value) => updateProvider('webdav', { path: value }), {
              placeholder: 'notebook',
              helpAnchor: 'webdav-path',
            }),
          ];
        } else {
          fields = [
            fieldGrid(
              's3-endpoint',
              textField(t('settingsEndpoint'), config.endpoint, (value) => updateProvider('s3', { endpoint: value }), {
                placeholder: 'https://s3.ap-northeast-1.amazonaws.com',
                helpAnchor: 's3-endpoint',
              }),
              textField(t('settingsRegion'), config.region, (value) => updateProvider('s3', { region: value }), {
                placeholder: 'ap-northeast-1',
                helpAnchor: 's3-region',
              }),
            ),
            fieldGrid(
              's3-bucket',
              textField(t('settingsBucket'), config.bucket, (value) => updateProvider('s3', { bucket: value }), {
                helpAnchor: 's3-bucket',
              }),
              textField(t('settingsPrefix'), config.prefix, (value) => updateProvider('s3', { prefix: value }), {
                placeholder: 'notebook',
                helpAnchor: 's3-prefix',
              }),
            ),
            fieldGrid(
              's3-auth',
              textField(t('settingsAccessKey'), config.accessKeyId, (value) => updateProvider('s3', { accessKeyId: value }), {
                helpAnchor: 's3-access-key-id',
              }),
              secretField(t('settingsSecretKey'), 's3', 'secretAccessKey', secrets.s3 === true, 's3-secret-access-key'),
            ),
          ];
        }
        return h(
          'div',
          { className: 'dsh-nb-settingsPanel' },
          h(
            'div',
            { className: 'dsh-nb-providerTop' },
            h('h3', { className: 'dsh-nb-settingsHeading' }, providerTitle(provider)),
            h(
              'div',
              { className: 'dsh-nb-providerBadge' + (syncState.provider === provider ? ' isOn' : '') },
              syncState.provider === provider ? t('settingsProviderEnabled') : t('settingsProviderDisabled'),
            ),
          ),
          providerHead(provider),
          provider === 'google'
            ? h('p', { className: 'dsh-nb-settingsHint' }, t('settingsMode') + ' \u00b7 ' + t('settingsModeOauth'))
            : null,
          fields,
          testRow(provider),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-nb-helpLink',
              onClick: () => goToHelp(provider),
            },
            t('settingsViewFull'),
          ),
        );
      };

      const updateNotes = (patch) =>
        setNotes((previous) => ({ ...(previous || DEFAULT_NOTES_SETTINGS), ...patch }));
      const runUpdateCheck = async () => {
        setUpdateBusy(true);
        setUpdateError(null);
        setUpdateDispatchError(null);
        try {
          const result = await store.checkEditorUpdate();
          setEditorInfo((previous) => ({
            ...(previous || {}),
            tiptap: result.current || previous?.tiptap || '',
            latestTiptap: result.latest,
            updateAvailable: result.updateAvailable,
            checkedAt: result.checkedAt,
          }));
          if (result.error) setUpdateError(result.error);
        } catch (error) {
          setUpdateError(errorMessage(error));
        } finally {
          setUpdateBusy(false);
        }
      };
      const startUpdate = async () => {
        setUpdateConfirmOpen(false);
        setUpdateDispatchBusy(true);
        setUpdateDispatchError(null);
        try {
          const result = await store.startEditorUpdate();
          setUpdateDispatch(result);
          if (result?.state === 'manual' && typeof result.url === 'string' && typeof window !== 'undefined') {
            try {
              window.open(result.url, '_blank', 'noopener,noreferrer');
            } catch (error) {
              /* the manual link is still shown in the settings panel */
            }
          }
        } catch (error) {
          setUpdateDispatchError(errorMessage(error));
        } finally {
          setUpdateDispatchBusy(false);
        }
      };
      const updateWorkflowStatusText = () => {
        if (updateDispatch === null) return '';
        switch (updateDispatch.state) {
          case 'queued':
            return t('settingsUpdateQueued');
          case 'dispatched':
            return t('settingsUpdateDispatched');
          case 'in_progress':
            return t('settingsUpdateInProgress');
          case 'success':
            return t('settingsUpdateSucceeded');
          case 'failure':
            return t('settingsUpdateFailed');
          case 'manual':
            return t('settingsUpdateManual', { reason: updateDispatch.reason || 'GitHub Actions' });
          default:
            return '';
        }
      };
      const updateInFlight =
        updateDispatch !== null && ['queued', 'in_progress', 'dispatched'].includes(updateDispatch.state);
      const updateSucceeded =
        updateDispatch !== null &&
        updateDispatch.state === 'success' &&
        updateDispatch.targetVersion === editorInfo?.latestTiptap;
      const numberField = (label, value, min, max, step, onChange) =>
        h(
          'label',
          { className: 'dsh-nb-field' },
          h('span', { className: 'dsh-nb-fieldLabel' }, label),
          h('input', {
            type: 'number',
            className: 'dsh-nb-settingsInput dsh-nb-numberInput',
            min,
            max,
            step,
            value: value === undefined || value === null ? '' : value,
            onChange: (event) => {
              const next = Number(event.target.value);
              if (Number.isFinite(next)) onChange(next);
            },
          }),
        );
      const updateStatus = () => {
        if (updateError !== null) return t('settingsUpdateCheckFailed', { error: updateError });
        if (editorInfo === null || editorInfo.updateAvailable === null || editorInfo.updateAvailable === undefined) {
          return t('settingsAboutNotChecked');
        }
        if (editorInfo.updateAvailable === true) return t('settingsAboutUpdateAvailable', { version: editorInfo.latestTiptap || '' });
        return t('settingsAboutUpToDate');
      };
      const notesPanel = settings === null ? null : h(
        'div',
        { className: 'dsh-nb-settingsPanel' },
        h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsNotesHeading')),
        h(
          'div',
          { className: 'dsh-nb-settingsGrid' },
          h(
            'label',
            { className: 'dsh-nb-field' },
            h('span', { className: 'dsh-nb-fieldLabel' }, t('settingsDefaultMode')),
            h(
              'select',
              {
                className: 'dsh-nb-settingsInput',
                value: notes?.defaultMode || 'wysiwyg',
                onChange: (event) => updateNotes({ defaultMode: event.target.value }),
              },
              h('option', { value: 'wysiwyg' }, t('settingsModeWysiwyg')),
              h('option', { value: 'markdown' }, t('settingsModeMarkdown')),
            ),
          ),
          h(
            'div',
            { className: 'dsh-nb-field' },
            h('span', { className: 'dsh-nb-fieldLabel' }, t('settingsAiModel')),
            h(AiModelPicker, {
              t,
              value: notes?.aiModel ?? null,
              catalog: aiCatalog,
              busy: aiCatalogBusy,
              error: aiCatalogError,
              onChange: (value) => updateNotes({ aiModel: value }),
              onReload: () => void loadAiCatalog(),
            }),
            h('p', { className: 'dsh-nb-settingsHint' }, t('settingsAiModelHint')),
          ),
        ),
        h(
          'div',
          { className: 'dsh-nb-settingsGrid' },
          numberField(t('settingsFontSize'), notes?.fontSize, 12, 24, 1, (value) => updateNotes({ fontSize: value })),
          h(
            'div',
            { className: 'dsh-nb-field' },
            h('span', { className: 'dsh-nb-fieldLabel' }, t('settingsLineWidth')),
            h(
              'div',
              { className: 'dsh-nb-lineWidthRow' },
              h(
                'select',
                {
                  className: 'dsh-nb-settingsInput',
                  'aria-label': t('settingsLineWidth'),
                  value: notes?.lineWidthMode || 'auto',
                  onChange: (event) => updateNotes({ lineWidthMode: event.target.value }),
                },
                h('option', { value: 'auto' }, t('settingsLineWidthAuto')),
                h('option', { value: 'custom' }, t('settingsLineWidthCustom')),
              ),
              notes?.lineWidthMode === 'custom'
                ? h('input', {
                    type: 'number',
                    className: 'dsh-nb-settingsInput dsh-nb-numberInput',
                    'aria-label': t('settingsLineWidth'),
                    min: 480,
                    max: 1200,
                    step: 10,
                    value: notes?.lineWidth ?? '',
                    onChange: (event) => {
                      const next = Number(event.target.value);
                      if (Number.isFinite(next)) updateNotes({ lineWidth: next });
                    },
                  })
                : null,
            ),
            h('p', { className: 'dsh-nb-settingsHint' }, t('settingsLineWidthHint')),
          ),
        ),
        h(
          'div',
          { className: 'dsh-nb-settingsGrid' },
          numberField(t('settingsAutosaveMs'), notes?.autosaveMs, 300, 5000, 50, (value) => updateNotes({ autosaveMs: value })),
          h(
            'label',
            { className: 'dsh-nb-field' },
            h('span', { className: 'dsh-nb-fieldLabel' }, t('settingsSort')),
            h(
              'select',
              {
                className: 'dsh-nb-settingsInput',
                value: notes?.sort || 'updated-desc',
                onChange: (event) => updateNotes({ sort: event.target.value }),
              },
              h('option', { value: 'updated-desc' }, t('settingsSortUpdatedDesc')),
              h('option', { value: 'updated-asc' }, t('settingsSortUpdatedAsc')),
              h('option', { value: 'title-asc' }, t('settingsSortTitleAsc')),
              h('option', { value: 'title-desc' }, t('settingsSortTitleDesc')),
            ),
          ),
        ),
        h(
          'label',
          { className: 'dsh-nb-field' },
          h('span', { className: 'dsh-nb-fieldLabel' }, t('settingsTemplate')),
          h('textarea', {
            className: 'dsh-nb-settingsTextarea',
            rows: 4,
            value: notes?.template || '',
            spellCheck: false,
            onChange: (event) => updateNotes({ template: event.target.value }),
          }),
          h('p', { className: 'dsh-nb-settingsHint' }, t('settingsTemplateHint')),
        ),
        h('div', { className: 'dsh-nb-settingsDivider' }),
        h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsAboutHeading')),
        h(
          'div',
          { className: 'dsh-nb-aboutList' },
          h(
            'div',
            { className: 'dsh-nb-aboutRow' },
            h('span', null, t('settingsAboutNotebook')),
            h('span', { className: 'dsh-nb-aboutValue' }, editorInfo?.version || '—'),
          ),
          h(
            'div',
            { className: 'dsh-nb-aboutRow' },
            h('span', null, t('settingsAboutTiptap')),
            h('span', { className: 'dsh-nb-aboutValue' }, editorInfo?.tiptap || '—'),
          ),
          h(
            'div',
            { className: 'dsh-nb-aboutRow' },
            h('span', null, t('settingsAboutUpdate')),
            h('span', { className: 'dsh-nb-aboutValue', role: 'status', 'aria-live': 'polite' }, updateStatus()),
          ),
        ),
        h('p', { className: 'dsh-nb-settingsHint' }, t('settingsAboutUpdateHint')),
        h(
          'div',
          { className: 'dsh-nb-settingsRow' },
          h(
            'button',
            { type: 'button', className: 'dsh-nb-btn', disabled: updateBusy, onClick: () => void runUpdateCheck() },
            updateBusy ? t('settingsCheckingUpdate') : t('settingsCheckUpdate'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-nb-btn dsh-nb-btn-primary',
              disabled:
                updateBusy ||
                updateDispatchBusy ||
                editorInfo?.updateAvailable !== true ||
                updateInFlight ||
                updateSucceeded,
              onClick: () => setUpdateConfirmOpen(true),
            },
            updateDispatchBusy ? t('settingsStartingUpdate') : t('settingsStartUpdate'),
          ),
        ),
        updateDispatchError === null
          ? null
          : h('p', { className: 'dsh-nb-validation isBad', role: 'alert' }, t('settingsUpdateStartError', { error: updateDispatchError })),
        updateDispatch === null
          ? null
          : h(
              'div',
              { className: 'dsh-nb-updateStatus', role: 'status', 'aria-live': 'polite' },
              h('p', { className: 'dsh-nb-settingsHint' }, updateWorkflowStatusText()),
              updateDispatch.error
                ? h('p', { className: 'dsh-nb-settingsHint' }, t('settingsUpdateStatusError', { error: updateDispatch.error }))
                : null,
              updateDispatch.url
                ? h(
                    'a',
                    { href: updateDispatch.url, target: '_blank', rel: 'noopener noreferrer', className: 'dsh-nb-helpLink' },
                    updateDispatch.state === 'manual' ? t('settingsUpdateOpenActions') : t('settingsUpdateOpenRun'),
                  )
                : null,
            ),
      );

      const showZhTwGuide = t('panel') === '筆記本';
      const helpPanel = h(
        'div',
        { className: 'dsh-nb-settingsPanel' },
        h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsTabHelp')),
        h('p', { className: 'dsh-nb-settingsText' }, t('settingsHelpIntro')),
        SETTINGS_HELP_SECTIONS.map((section) => {
          const guide = showZhTwGuide ? SETTINGS_GUIDES_ZH_TW[section.id] : null;
          return h(
            'details',
            {
              key: section.id,
              id: 'dsh-nb-help-' + section.id,
              className: 'dsh-nb-helpSection dsh-nb-guideSection',
              open: openHelp[section.id] === true,
              onToggle: (event) => {
                const nextOpen = event.currentTarget.open;
                setOpenHelp((previous) => (previous[section.id] === nextOpen ? previous : { ...previous, [section.id]: nextOpen }));
              },
            },
            h(
              'summary',
              { className: 'dsh-nb-helpSummary' },
              h('span', { className: 'dsh-nb-helpHeading' }, t(section.label)),
              h('span', { className: 'dsh-nb-helpChevron', 'aria-hidden': 'true' }, '▾'),
            ),
            guide !== null ? renderGuide(guide) : h('p', { className: 'dsh-nb-helpBody' }, t(section.text)),
          );
        }),
      );

      let panel = null;
      if (loading) panel = h('div', { className: 'dsh-nb-settingsPanel' }, h(NotebookLoading, { t }));
      else if (loadError !== null) {
        panel = h(
          'div',
          { className: 'dsh-nb-settingsPanel' },
          h('p', { className: 'dsh-nb-settingsError' }, t('settingsLoadFailed') + ' ' + loadError),
        );
      } else if (tab === 'local') panel = localPanel;
      else if (tab === 'notes') panel = notesPanel;
      else if (tab === 'help') panel = helpPanel;
      else panel = providerPanel(tab);

      const status = saving
        ? t('settingsSaving')
        : saveError !== null
          ? saveError
          : dirty
            ? t('settingsDirty')
            : t('settingsSaved');

      return createPortal(
        h(
          'div',
          {
            className: 'dsh-nb-settingsOverlay',
            onMouseDown: (event) => {
              if (event.target === event.currentTarget) requestClose();
            },
          },
          h(
            'div',
            {
              className: 'dsh-nb-settingsDialog',
              ref: dialogRef,
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'dsh-nb-settings-title',
              tabIndex: -1,
              onKeyDown: handleKeyDown,
            },
            h(
              'header',
              { className: 'dsh-nb-settingsHeader' },
              h(
                'div',
                null,
                h('h2', { id: 'dsh-nb-settings-title', className: 'dsh-nb-settingsTitle' }, t('settingsTitle')),
                h('p', { className: 'dsh-nb-settingsSubtitle' }, t('settingsSubtitle')),
                h('p', { className: 'dsh-nb-settingsRoot', title: settings?.local?.dir || '' }, t('settingsCurrentRoot', { dir: settings?.local?.dir || '' })),
              ),
              h(IconButton, { label: t('settingsClose'), icon: 'close', size: 16, onClick: requestClose }),
            ),
            h(
              'div',
              {
                className: 'dsh-nb-settingsTabs',
                role: 'tablist',
                'aria-label': t('settingsTitle'),
                'aria-orientation': 'horizontal',
                onKeyDown: (event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  const ids = SETTINGS_TABS.map((entry) => entry.id);
                  const index = ids.indexOf(tab);
                  let next = null;
                  if (event.key === 'ArrowRight') next = ids[(index + 1) % ids.length];
                  else if (event.key === 'ArrowLeft') next = ids[(index - 1 + ids.length) % ids.length];
                  else if (event.key === 'Home') next = ids[0];
                  else if (event.key === 'End') next = ids[ids.length - 1];
                  if (next !== null) {
                    event.preventDefault();
                    selectSettingsTab(next);
                    document.getElementById('dsh-nb-settings-tab-' + next)?.focus();
                  }
                },
              },
              SETTINGS_TABS.map((entry) => {
                const dotClass =
                  'dsh-nb-settingsDot' +
                  (sync?.provider === entry.id ? ' isActive' : '') +
                  (testState[entry.id]?.result?.ok === false ? ' isError' : '');
                return h(
                  'button',
                  {
                    key: entry.id,
                    type: 'button',
                    role: 'tab',
                    id: 'dsh-nb-settings-tab-' + entry.id,
                    'aria-selected': tab === entry.id,
                    'aria-controls': 'dsh-nb-settings-panel',
                    tabIndex: tab === entry.id ? 0 : -1,
                    className: 'dsh-nb-settingsTab' + (tab === entry.id ? ' isActive' : ''),
                    onClick: () => selectSettingsTab(entry.id),
                  },
                  entry.label === 'settingsTabHelp' || entry.label === 'settingsTabNotes' ? null : h('span', { className: dotClass }),
                  h('span', null, t(entry.label)),
                );
              }),
            ),
            h(
              'div',
              {
                className: 'dsh-nb-settingsBody',
                id: 'dsh-nb-settings-panel',
                role: 'tabpanel',
                'aria-labelledby': 'dsh-nb-settings-tab-' + tab,
              },
              panel,
            ),
            h(
              'footer',
              { className: 'dsh-nb-settingsFooter' },
              h('span', { className: 'dsh-nb-settingsStatus', role: 'status', 'aria-live': 'polite' }, status),
              h(
                'div',
                { className: 'dsh-nb-settingsFooterActions' },
                h('button', { type: 'button', className: 'dsh-nb-btn', onClick: requestClose, disabled: saving }, t('cancel')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-nb-btn dsh-nb-btn-primary',
                    onClick: save,
                    disabled: saving || loading || !dirty,
                  },
                  t('settingsSave'),
                ),
              ),
            ),
            discardOpen
              ? h(
                  'div',
                  { className: 'dsh-nb-settingsDiscard' },
                  h(
                    'div',
                    { className: 'dsh-nb-settingsDiscardPanel', role: 'alertdialog', 'aria-modal': 'true' },
                    h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsDiscardTitle')),
                    h('p', { className: 'dsh-nb-settingsText' }, t('settingsDiscardBody')),
                    h(
                      'div',
                      { className: 'dsh-nb-settingsFooterActions' },
                      h('button', { type: 'button', className: 'dsh-nb-btn', onClick: () => setDiscardOpen(false) }, t('cancel')),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-nb-btn dsh-nb-btn-primary',
                          onClick: () => {
                            setDiscardOpen(false);
                            onClose();
                          },
                        },
                        t('settingsDiscardConfirm'),
                      ),
                    ),
                  ),
                )
              : null,
            updateConfirmOpen
              ? h(
                  'div',
                  { className: 'dsh-nb-settingsDiscard' },
                  h(
                    'div',
                    { className: 'dsh-nb-settingsDiscardPanel', role: 'alertdialog', 'aria-modal': 'true' },
                    h('h3', { className: 'dsh-nb-settingsHeading' }, t('settingsUpdateConfirmTitle')),
                    h(
                      'p',
                      { className: 'dsh-nb-settingsText dsh-nb-updateConfirmVersions' },
                      t('settingsUpdateConfirmVersions', {
                        current: editorInfo?.tiptap || '—',
                        target: editorInfo?.latestTiptap || '—',
                      }),
                    ),
                    h(
                      'p',
                      { className: 'dsh-nb-settingsHint' },
                      t('settingsUpdateConfirmBody', { target: editorInfo?.latestTiptap || '' }),
                    ),
                    h(
                      'div',
                      { className: 'dsh-nb-settingsFooterActions' },
                      h('button', { type: 'button', className: 'dsh-nb-btn', onClick: () => setUpdateConfirmOpen(false) }, t('cancel')),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-nb-btn dsh-nb-btn-primary',
                          disabled: updateDispatchBusy,
                          onClick: () => void startUpdate(),
                        },
                        t('settingsUpdateConfirmAction'),
                      ),
                    ),
                  ),
                )
              : null,
          ),
        ),
        document.body,
      );
    }

    function NotebookPage(props) {
      const { t, notebook: store } = props;
      const state = useSnapshot(store);
      const [renamingFolderId, setRenamingFolderId] = React.useState(null);
      const [confirm, setConfirm] = React.useState(null);
      const [focusNoteId, setFocusNoteId] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [downloadNotice, setDownloadNotice] = React.useState(null);
      const [dragWidth, setDragWidth] = React.useState(null);
      const [settingsOpen, setSettingsOpen] = React.useState(false);
      const noticeTimerRef = React.useRef(null);
      const resizeCleanupRef = React.useRef(null);

      React.useEffect(
        () => () => {
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          if (resizeCleanupRef.current !== null) resizeCleanupRef.current();
        },
        [],
      );

      const startResize = (event) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = state.treeWidth;
        const onMove = (moveEvent) => {
          const next = Math.min(480, Math.max(200, startWidth + moveEvent.clientX - startX));
          setDragWidth(next);
        };
        const finish = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', finish);
          window.removeEventListener('pointercancel', finish);
          document.body.classList.remove('dsh-nb-resizing');
          resizeCleanupRef.current = null;
          setDragWidth((current) => {
            if (current !== null) store.setTreeWidth(current);
            return null;
          });
        };
        resizeCleanupRef.current = finish;
        document.body.classList.add('dsh-nb-resizing');
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
      };

      const saveNow = async () => {
        const saved = await store.flush();
        showNotice(saved ? t('savedNotice') : t('saveFailed'));
      };

      const showNotice = (text) => {
        setDownloadNotice(null);
        setNotice(text);
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = setTimeout(() => setNotice(null), 2400);
      };

      const showDownloadNotice = (result) => {
        setNotice(null);
        setDownloadNotice(result);
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = setTimeout(() => setDownloadNotice(null), 12000);
      };

      const revealDownloaded = async () => {
        try {
          await store.revealDownload();
        } catch (error) {
          showNotice(t('downloadRevealFailed', { error: errorMessage(error) }));
        }
      };

      const activeNote = state.notes.find((note) => note.id === state.activeNoteId) || null;
      const activeFolder =
        state.activeFolderId === null ? null : state.folders.find((folder) => folder.id === state.activeFolderId) || null;

      if (state.loading) {
        return h(
          'section',
          { className: 'dsh-nb-page', 'aria-label': t('title') },
          h('style', null, CSS),
          h(NotebookLoading, { t }),
        );
      }
      if (state.storageError !== null) {
        return h(
          'section',
          { className: 'dsh-nb-page', 'aria-label': t('title') },
          h('style', null, CSS),
          h(NotebookUnavailable, {
            t,
            message: state.storageError,
            onRetry: () => void store.retryInit(),
            onSettings: () => setSettingsOpen(true),
          }),
          settingsOpen
            ? h(SettingsDialog, {
                t,
                store,
                onClose: () => setSettingsOpen(false),
                onApplied: () => void store.retryInit(),
              })
            : null,
        );
      }

      const selectNoteSafely = (noteId) => {
        void store.selectNote(noteId).catch(() => showNotice(t('loadFailed')));
      };

      const handleNewNote = async (folderId) => {
        try {
          const note = await store.createNote(folderId === undefined ? state.activeFolderId : folderId);
          if (note !== null) setFocusNoteId(note.id);
        } catch (error) {
          showNotice(t('saveFailed'));
        }
      };

      const handleNewFolder = async (parentId) => {
        try {
          const folder = await store.createFolder(parentId === undefined ? state.activeFolderId : parentId);
          if (folder !== null) setRenamingFolderId(folder.id);
        } catch (error) {
          showNotice(t('saveFailed'));
        }
      };

      const handleEndRename = async (folderId, value) => {
        if (value !== null) {
          try {
            await store.renameFolder(folderId, value);
          } catch (error) {
            showNotice(t('saveFailed'));
          }
        }
        setRenamingFolderId(null);
      };

      const requestDeleteNote = (note) => {
        setConfirm({ kind: 'note', id: note.id, name: note.title === '' ? t('untitledNote') : note.title });
      };

      const requestDeleteFolder = (folder) => {
        const ids = new Set([folder.id]);
        const stack = [folder.id];
        while (stack.length > 0) {
          const current = stack.pop();
          for (const candidate of state.folders) {
            if (candidate.parentId === current && !ids.has(candidate.id)) {
              ids.add(candidate.id);
              stack.push(candidate.id);
            }
          }
        }
        const count = state.notes.filter((note) => ids.has(note.folderId)).length;
        setConfirm({ kind: 'folder', id: folder.id, name: folder.name, count });
      };

      const confirmDelete = async () => {
        if (confirm === null) return;
        const target = confirm;
        setConfirm(null);
        try {
          if (target.kind === 'note') await store.deleteNote(target.id);
          else await store.deleteFolder(target.id);
          showNotice(t('deletedNotice'));
        } catch (error) {
          showNotice(t('saveFailed'));
        }
      };

      const handleMoveNote = async (noteId, folderId) => {
        try {
          if (await store.moveNote(noteId, folderId)) showNotice(t('movedNotice'));
        } catch (error) {
          showNotice(t('saveFailed'));
        }
      };

      return h(
        'section',
        {
          className: 'dsh-nb-page',
          'aria-label': t('title'),
          onKeyDown: (event) => {
            const modifier = event.metaKey || event.ctrlKey;
            if (!modifier || event.key.toLowerCase() !== 's') return;
            event.preventDefault();
            saveNow();
          },
        },
        h('style', null, CSS),
        state.treeCollapsed
          ? h(
              'div',
              { className: 'dsh-nb-rail' },
              h(IconButton, {
                label: t('showTree'),
                icon: 'panelLeftOpen',
                size: 16,
                onClick: () => store.setTreeCollapsed(false),
              }),
            )
          : h(
              'div',
              {
                className: 'dsh-nb-treePane',
                style: { '--dsh-nb-tree-width': (dragWidth === null ? state.treeWidth : dragWidth) + 'px' },
              },
              h(NotebookTree, {
                state,
                t,
                renamingId: renamingFolderId,
                onCollapse: () => store.setTreeCollapsed(true),
                onSettings: () => setSettingsOpen(true),
                onSelectNote: selectNoteSafely,
                onSelectFolder: store.selectFolder,
                onToggleFolder: store.toggleFolder,
                onNewNote: handleNewNote,
                onNewFolder: handleNewFolder,
                onStartRename: setRenamingFolderId,
                onEndRename: handleEndRename,
                onDeleteNote: requestDeleteNote,
                onDeleteFolder: requestDeleteFolder,
                onMoveNote: handleMoveNote,
                onQuery: store.setQuery,
              }),
              h('div', {
                className: 'dsh-nb-treeResizer',
                role: 'separator',
                'aria-orientation': 'vertical',
                'aria-label': t('resizeTree'),
                onPointerDown: startResize,
                onDoubleClick: () => store.setTreeWidth(272),
              }),
            ),
        h(
          'div',
          { className: 'dsh-nb-main' },
          activeNote === null
            ? h(NotebookHome, {
                state,
                t,
                folder: activeFolder,
                onNewNote: handleNewNote,
                onNewFolder: handleNewFolder,
                onSelectNote: selectNoteSafely,
              })
            : activeNote.content === undefined
              ? h(NotebookNoteLoading, {
                  t,
                  error: state.noteError,
                  onRetry: () => void store.reloadActiveNote(),
                })
              : h(NoteEditor, {
                key: activeNote.id + ':' + (activeNote.revision || 0) + ':' + (state.notesSettings?.defaultMode || 'wysiwyg'),
                note: activeNote,
                store,
                t,
                state,
                autoFocusTitle: focusNoteId === activeNote.id,
                onTitleFocused: () => setFocusNoteId(null),
                onNotice: showNotice,
                onDownloaded: showDownloadNotice,
                onDelete: requestDeleteNote,
                onSaveNow: saveNow,
              }),
        ),
        notice === null
          ? null
          : h('div', { className: 'dsh-nb-toast', role: 'status', 'aria-live': 'polite' }, notice),
        downloadNotice === null
          ? null
          : h(
              'div',
              { className: 'dsh-nb-downloadToast', role: 'status', 'aria-live': 'polite' },
              downloadNotice.error !== undefined
                ? h('span', { className: 'dsh-nb-downloadToastText' }, t('downloadFailed', { error: downloadNotice.error }))
                : h(
                    React.Fragment,
                    null,
                    h('span', { className: 'dsh-nb-downloadToastText' }, t('downloadSaved', { path: downloadNotice.path })),
                    h(
                      'button',
                      { type: 'button', className: 'dsh-nb-downloadToastAction', onClick: () => void revealDownloaded() },
                      t('revealDownload'),
                    ),
                  ),
            ),
        settingsOpen
          ? h(SettingsDialog, {
              t,
              store,
              onClose: () => setSettingsOpen(false),
              onApplied: () => void store.retryInit(),
            })
          : null,
        confirm === null
          ? null
          : h(ConfirmDialog, {
              title: confirm.kind === 'note' ? t('deleteNoteTitle') : t('deleteFolderTitle'),
              body:
                confirm.kind === 'note'
                  ? t('deleteNoteBody', { name: confirm.name })
                  : t('deleteFolderBody', { name: confirm.name, count: confirm.count }),
              confirmLabel: t('confirmDelete'),
              cancelLabel: t('cancel'),
              onConfirm: confirmDelete,
              onCancel: () => setConfirm(null),
            }),
      );
    }

    /* ------------------------------------------------------------------ */
    /* Styles                                                              */
    /* ------------------------------------------------------------------ */

    const CSS = `
.dsh-nb-page{position:relative;display:flex;height:100%;min-height:0;overflow:hidden;box-sizing:border-box;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6;}
.dsh-nb-page :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsh-nb-tree{display:flex;flex-direction:column;flex:none;width:272px;min-width:0;min-height:0;border-right:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);}
.dsh-nb-treePane{position:relative;display:flex;flex:none;width:var(--dsh-nb-tree-width,272px);min-height:0;max-width:480px;border-right:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-treePane .dsh-nb-tree{width:100%;height:100%;border-right:0;}
.dsh-nb-treeResizer{position:absolute;top:0;right:-3px;bottom:0;width:6px;z-index:2;cursor:col-resize;background:transparent;}
.dsh-nb-treeResizer:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);}
body.dsh-nb-resizing,body.dsh-nb-resizing *{cursor:col-resize !important;user-select:none !important;}
.dsh-nb-rail{flex:none;display:flex;flex-direction:column;align-items:center;width:40px;min-height:0;padding-top:18px;border-right:.5px solid var(--dsw-alias-border-l1);}
html[data-platform='darwin'] .dsh-nb-rail{padding-top:calc(18px + var(--dsh-frame-top-clearance,0px));}
.dsh-nb-treeHead{flex:none;display:grid;gap:10px;padding:18px 12px 10px;}
html[data-platform='darwin'] .dsh-nb-treeHead{padding-top:calc(18px + var(--dsh-frame-top-clearance,0px));}
.dsh-nb-treeTitleRow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px;}
.dsh-nb-treeTitle{margin:0;font-size:16px;line-height:24px;font-weight:600;}
.dsh-nb-treeActions{display:flex;align-items:center;gap:2px;}
.dsh-nb-search{display:flex;align-items:center;gap:6px;height:30px;padding:0 6px 0 9px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);}
.dsh-nb-search:focus-within{border-color:var(--dsw-alias-border-l2);}
.dsh-nb-searchIcon{flex:none;}
.dsh-nb-searchInput{flex:1;min-width:0;border:0;outline:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:0;}
.dsh-nb-searchInput::placeholder{color:var(--dsw-alias-label-secondary);}
.dsh-nb-searchClear{width:20px !important;height:20px !important;flex:none;}
.dsh-nb-treeScroll{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;padding:2px 8px 16px;}
.dsh-nb-treeList,.dsh-nb-treeGroup{list-style:none;margin:0;padding:0;}
.dsh-nb-treeGroup{margin-left:5px;}
.dsh-nb-row{display:flex;align-items:center;gap:5px;box-sizing:border-box;width:100%;min-width:0;height:30px;margin:1px 0;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;user-select:none;}

.dsh-nb-row.isProtected .dsh-nb-rowLabel{color:var(--dsw-alias-state-warn-label);}
.dsh-nb-row.isProtected .dsh-nb-folderGlyph,.dsh-nb-row.isProtected .dsh-nb-noteGlyph{color:var(--dsw-alias-state-warn-primary);}
.dsh-nb-lockGlyph{flex:none;color:var(--dsw-alias-state-warn-primary);}
.dsh-nb-aiActions{flex:none;display:flex;align-items:center;gap:2px;}
.dsh-nb-aiWrap{display:inline-flex;}
.dsh-nb-aiBusy{flex:none;padding:0 4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}
.dsh-nb-aiOverlay{position:fixed;inset:0;z-index:10030;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);}
.dsh-nb-aiDialog{display:flex;flex-direction:column;width:min(880px,94vw);max-height:min(86vh,760px);border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);overflow:hidden;}
.dsh-nb-aiHead{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px 10px;}
.dsh-nb-aiTitle{margin:0;font-size:16px;line-height:24px;font-weight:600;}
.dsh-nb-aiBody{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;padding:4px 18px 12px;overflow:auto;}
.dsh-nb-aiMeta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-aiBadge{padding:2px 8px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-size:11px;line-height:16px;}
.dsh-nb-aiSummary{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);}
.dsh-nb-aiPlanList{margin:0;padding-left:20px;display:grid;gap:6px;font-size:13px;line-height:20px;}
.dsh-nb-aiFoot{flex:none;display:flex;justify-content:flex-end;gap:8px;padding:10px 18px 14px;border-top:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-diff{flex:1;min-height:120px;overflow:auto;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px 0;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12.5px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;}
.dsh-nb-diffLine{display:flex;gap:8px;padding:0 12px;}
.dsh-nb-diffLine.isAdd{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);}
.dsh-nb-diffLine.isDel{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);}
.dsh-nb-diffSign{flex:none;width:12px;color:var(--dsw-alias-label-secondary);user-select:none;}
.dsh-nb-diffLine.isAdd .dsh-nb-diffSign{color:var(--dsw-alias-state-success-primary);}
.dsh-nb-diffLine.isDel .dsh-nb-diffSign{color:var(--dsw-alias-state-error-primary);}
.dsh-nb-diffText{flex:1;min-width:0;}.dsh-nb-row:hover{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-row.isActive{background:var(--dsw-alias-interactive-bg-active);font-weight:500;}
.dsh-nb-row.isDrop{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary);}
.dsh-nb-rowLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-rowMeta{flex:none;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;}
.dsh-nb-rowActions{display:flex;flex:none;align-items:center;gap:1px;opacity:0;pointer-events:none;transition:opacity .12s ease;}
.dsh-nb-row:hover .dsh-nb-rowActions,.dsh-nb-row:focus-within .dsh-nb-rowActions,.dsh-nb-row.isActive .dsh-nb-rowActions{opacity:1;pointer-events:auto;}
.dsh-nb-rowActions .dsh-nb-iconBtn{width:22px;height:22px;}
.dsh-nb-chevron{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:-3px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transform:rotate(0deg);transition:transform .12s ease;}
.dsh-nb-chevron.isOpen{transform:rotate(90deg);}
.dsh-nb-chevron:hover{color:var(--dsw-alias-label-primary);}
.dsh-nb-noteGlyph,.dsh-nb-folderGlyph{flex:none;display:inline-flex;color:var(--dsw-alias-label-secondary);}
.dsh-nb-noteRow{padding-right:4px;}
.dsh-nb-renameInput{flex:1;min-width:0;height:22px;padding:0 5px;border:1px solid var(--dsw-alias-brand-primary);border-radius:5px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none;}
.dsh-nb-treeFoot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;border-top:.5px solid var(--dsw-alias-border-l1);font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-saveState{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-treeEmpty{padding:18px 10px;}
.dsh-nb-treeEmpty p{margin:0 0 6px;font-size:13px;line-height:20px;}
.dsh-nb-results{padding:6px 0;}
.dsh-nb-resultsHead{margin:2px 8px 6px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-resultRow{height:auto;min-height:40px;padding:5px 6px;}
.dsh-nb-resultBody{flex:1;min-width:0;display:grid;gap:1px;}
.dsh-nb-resultSnippet{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-resultPath{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;}
.dsh-nb-editor{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;}
.dsh-nb-editorHead{flex:none;display:flex;align-items:center;gap:12px;padding:13px 20px 8px;}
html[data-platform='darwin'] .dsh-nb-editorHead{padding-top:calc(13px + var(--dsh-frame-top-clearance,0px));}
.dsh-nb-titleInput{flex:1;min-width:0;height:44px;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:24px;line-height:32px;font-weight:600;outline:none;}
.dsh-nb-titleInput::placeholder{color:var(--dsw-alias-label-secondary);font-weight:500;}
.dsh-nb-titleInput:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-editorMeta{flex:none;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}
.dsh-nb-editorActions{flex:none;display:flex;align-items:center;gap:2px;}
.dsh-nb-iconBtn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;}
.dsh-nb-iconBtn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-iconBtn.isDanger:hover:enabled{color:var(--dsw-alias-state-error-primary);}
.dsh-nb-iconBtn:disabled{opacity:.4;cursor:default;}
.dsh-nb-editorBody{flex:1;min-height:0;min-width:0;display:flex;overflow:hidden;}
.dsh-nb-toolbar{flex:none;display:flex;align-items:center;gap:8px;padding:5px 16px;border-top:.5px solid var(--dsw-alias-border-l1);border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-toolbarScroll{flex:1;min-width:0;display:flex;align-items:center;gap:1px;overflow-x:auto;scrollbar-width:none;}
.dsh-nb-toolbarScroll::-webkit-scrollbar{display:none;}
.dsh-nb-tool{flex:none;display:inline-flex;align-items:center;justify-content:center;width:27px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;}
.dsh-nb-tool:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-tool:disabled{opacity:.35;cursor:default;}
.dsh-nb-toolGlyph{font-size:11px;line-height:1;font-weight:600;letter-spacing:-.02em;}
.dsh-nb-divider{flex:none;width:1px;height:16px;margin:0 4px;background:var(--dsw-alias-border-l1);}
.dsh-nb-tool.isOn{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);}
.dsh-nb-tooltip{position:fixed;z-index:10000;max-width:240px;transform:translateX(-50%);padding:5px 9px;border-radius:7px;background:var(--dsw-alias-tooltip-bg,var(--dsw-alias-toast-bg));color:var(--dsw-alias-tooltip-label,var(--dsw-alias-toast-label));font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;box-shadow:var(--dsw-shadow-lv2);}
.dsh-nb-sourceToggle{flex:none;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;}
.dsh-nb-sourceToggle:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-sourceToggle:disabled{opacity:.4;cursor:default;}
.dsh-nb-sourceToolbar{flex:none;display:flex;align-items:center;gap:8px;padding:6px 16px;border-top:.5px solid var(--dsw-alias-border-l1);border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-sourceHint{flex:1;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-tiptapHost{flex:1;min-width:0;min-height:0;overflow:auto;scrollbar-gutter:stable;}
.dsh-nb-prose{box-sizing:border-box;min-height:100%;padding:18px 24px 48px;outline:none;font-size:14px;line-height:1.75;overflow-wrap:break-word;}
.dsh-nb-prose:focus-visible{outline:none;}
.dsh-nb-prose p.is-editor-empty:first-child::before{content:attr(data-placeholder);float:left;height:0;color:var(--dsw-alias-label-secondary);pointer-events:none;}
.dsh-nb-prose ul[data-type='taskList']{list-style:none;padding-left:.2em;}
.dsh-nb-prose ul[data-type='taskList'] li{display:flex;align-items:flex-start;gap:8px;}
.dsh-nb-prose ul[data-type='taskList'] li>label{margin-top:4px;}
.dsh-nb-prose ul[data-type='taskList'] li>label input{accent-color:var(--dsw-alias-brand-primary);}
.dsh-nb-prose ul[data-type='taskList'] li>div{flex:1;min-width:0;}
.dsh-nb-prose .tableWrapper{overflow-x:auto;}
.dsh-nb-prose td,.dsh-nb-prose th{position:relative;}
.dsh-nb-prose .selectedCell::after{content:'';position:absolute;inset:0;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 15%,transparent);pointer-events:none;}
.dsh-nb-prose .ProseMirror-selectednode{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
.dsh-nb-sourceArea{flex:1;min-width:0;min-height:0;box-sizing:border-box;margin:0 20px 16px;resize:none;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:14px 16px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:13.5px;line-height:1.7;outline:none;}
.dsh-nb-field{display:grid;gap:5px;margin:12px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-fieldInput{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;outline:none;}
.dsh-nb-fieldInput:focus{border-color:var(--dsw-alias-state-business-primary);}
.dsh-nb-fieldInput:focus-visible{outline-color:var(--dsw-alias-state-business-primary);}
.dsh-nb-fieldInput::placeholder{color:var(--dsw-alias-label-dimmed);}
.dsh-nb-editor:fullscreen{display:flex;flex-direction:column;width:100vw;height:100vh;background:var(--dsw-alias-bg-base);}
.dsh-nb-editor:fullscreen .dsh-nb-editorHead{padding-top:14px;}
.dsh-nb-settingsOverlay{position:fixed;inset:0;z-index:900;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);}
.dsh-nb-settingsDialog{position:relative;display:flex;flex-direction:column;width:min(860px,92vw);height:min(640px,86vh);border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);overflow:hidden;}
.dsh-nb-settingsDialog:focus{outline:none;}
.dsh-nb-settingsHeader{flex:none;display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 24px 14px;border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-settingsTitle{margin:0;font-size:16px;line-height:24px;font-weight:600;}
.dsh-nb-settingsSubtitle{margin:3px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-settingsRoot{margin:2px 0 0;max-width:620px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left;}
.dsh-nb-settingsTabs{flex:none;display:flex;gap:2px;padding:8px 16px;border-bottom:.5px solid var(--dsw-alias-border-l1);overflow-x:auto;scrollbar-width:none;}
.dsh-nb-settingsTabs::-webkit-scrollbar{display:none;}
.dsh-nb-settingsTab{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap;}
.dsh-nb-settingsTab:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-settingsTab.isActive{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font-weight:500;}
.dsh-nb-settingsDot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-secondary);opacity:.55;}
.dsh-nb-settingsDot.isActive{background:var(--dsw-alias-brand-primary);opacity:1;}
.dsh-nb-settingsDot.isError{background:var(--dsw-alias-state-error-primary);opacity:1;}
.dsh-nb-settingsBody{flex:1;min-height:0;overflow:auto;padding:20px 24px 28px;scrollbar-gutter:stable;}
.dsh-nb-settingsPanel{display:flex;flex-direction:column;gap:12px;width:100%;max-width:720px;margin:0 auto;}
.dsh-nb-fieldGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;align-items:start;}
.dsh-nb-fieldGrid>.dsh-nb-field{margin-top:0;min-width:0;}
.dsh-nb-settingsPanel .dsh-nb-field{margin-top:0;}
.dsh-nb-testRow{display:flex;align-items:center;gap:12px;flex-wrap:wrap;}
.dsh-nb-testRow>.dsh-nb-settingsHint,.dsh-nb-testRow>.dsh-nb-validation{flex:1;min-width:220px;margin:0;}
.dsh-nb-settingsHeading{margin:0;font-size:14px;line-height:22px;font-weight:600;}
.dsh-nb-settingsText{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dsh-nb-settingsHint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-editor .dsh-nb-prose{max-width:var(--dsh-nb-editor-line-width,min(100%,1040px));margin-left:auto;margin-right:auto;font-size:var(--dsh-nb-editor-font-size,14px);}
.dsh-nb-editor .dsh-nb-sourceArea{max-width:var(--dsh-nb-editor-line-width,min(100%,1040px));margin-left:auto;margin-right:auto;font-size:var(--dsh-nb-editor-font-size,13.5px);}
.dsh-nb-lineWidthRow{display:flex;align-items:center;gap:8px;min-width:0;}
.dsh-nb-lineWidthRow>.dsh-nb-settingsInput{flex:1 1 auto;min-width:0;}
.dsh-nb-lineWidthRow>.dsh-nb-numberInput{flex:0 0 96px;width:96px;}
.dsh-nb-settingsGrid{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
.dsh-nb-settingsGrid>.dsh-nb-field{align-self:start;min-width:0;}
.dsh-nb-modelPicker{position:relative;min-width:0;}
.dsh-nb-modelTrigger{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-height:32px;padding:4px 8px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;outline:none;}
.dsh-nb-modelTrigger:hover{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-modelTrigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));}
.dsh-nb-modelTriggerIcon{flex:none;color:var(--dsw-alias-label-secondary);}
.dsh-nb-modelTriggerText{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-modelTriggerMeta{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-caption);font-size:12px;}
.dsh-nb-modelTriggerChevron{flex:none;margin-left:auto;color:var(--dsw-alias-label-caption);transition:transform 120ms ease;}
.dsh-nb-modelTriggerChevron.isOpen{transform:rotate(180deg);}
.dsh-nb-modelMenu{position:fixed;z-index:1200;display:flex;flex-direction:column;max-height:min(360px,calc(100dvh - 24px));padding:4px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);font-size:13px;line-height:18px;overflow:hidden;}
.dsh-nb-modelSearchRow{position:relative;flex:none;margin:2px 0 3px;}
.dsh-nb-modelSearch{box-sizing:border-box;width:100%;height:30px;padding:4px 28px 4px 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:20px;outline:none;}
.dsh-nb-modelSearch::placeholder{color:var(--dsw-alias-label-caption);}
.dsh-nb-modelSearch:focus{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-modelSearchClear{position:absolute;right:4px;top:50%;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;}
.dsh-nb-modelSearchClear:hover{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-modelList{min-height:0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:1px;}
.dsh-nb-modelGroupLabel{padding:7px 8px 3px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);font-weight:500;}
.dsh-nb-modelOption{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:5px 8px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:18px;text-align:left;cursor:pointer;outline:none;}
.dsh-nb-modelOption:hover,.dsh-nb-modelOption.isActive{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-modelOption:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px;}
.dsh-nb-modelOptionBody{display:flex;flex-direction:column;flex:1;min-width:0;gap:1px;}
.dsh-nb-modelOptionName{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;}
.dsh-nb-modelOptionNameText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-modelOptionSub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dsh-nb-modelBadge{flex:none;display:inline-flex;align-items:center;padding:1px 5px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:14px;}
.dsh-nb-modelCheck{flex:none;margin-left:auto;color:var(--dsw-alias-label-primary);}
.dsh-nb-modelStatus{padding:8px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;}
.dsh-nb-modelError{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;margin-bottom:3px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;}
.dsh-nb-modelWarning{padding:4px 8px;color:var(--dsw-alias-state-warn-label);font-size:11px;line-height:16px;}
.dsh-nb-modelWarningInline{margin:0;color:var(--dsw-alias-state-warn-label);font-size:11px;line-height:16px;}
.dsh-nb-modelRetry{padding:0;border:0;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;}
.dsh-nb-modelFooter{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:4px 6px 2px;border-top:.5px solid var(--dsw-alias-border-l1);margin-top:3px;}
.dsh-nb-modelFooterBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:3px 5px;border-radius:6px;cursor:pointer;}
.dsh-nb-modelFooterBtn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-modelFooterBtn:disabled{opacity:.5;cursor:default;}
.dsh-nb-numberInput{max-width:160px;}
.dsh-nb-settingsTextarea{box-sizing:border-box;width:100%;min-height:92px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;resize:vertical;outline:none;}
.dsh-nb-settingsTextarea:focus{border-color:var(--dsw-alias-state-business-primary);}
.dsh-nb-aboutList{display:grid;gap:6px;}
.dsh-nb-aboutRow{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:20px;}
.dsh-nb-updateStatus{display:grid;gap:4px;padding:9px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);}
.dsh-nb-updateStatus .dsh-nb-helpLink{font-size:12px;line-height:18px;}
.dsh-nb-updateConfirmVersions{font-weight:600;color:var(--dsw-alias-label-primary);}
.dsh-nb-aboutValue{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right;}
.dsh-nb-settingsError{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;}
.dsh-nb-settingsDivider{height:.5px;background:var(--dsw-alias-border-l1);margin:4px 0;}
.dsh-nb-settingsRow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.dsh-nb-field{display:flex;flex-direction:column;gap:6px;}
.dsh-nb-fieldLabel{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary);}
.dsh-nb-fieldRow{display:flex;align-items:center;gap:8px;}
.dsh-nb-settingsInput{flex:1 1 auto;min-width:0;box-sizing:border-box;min-height:32px;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;outline:none;}
.dsh-nb-settingsInput:focus{border-color:var(--dsw-alias-state-business-primary);}
.dsh-nb-settingsInput:focus-visible{outline-color:var(--dsw-alias-state-business-primary);}
.dsh-nb-settingsInput::placeholder{color:var(--dsw-alias-label-dimmed);}
.dsh-nb-settingsInput:disabled{opacity:.6;cursor:not-allowed;}
select.dsh-nb-settingsInput{max-width:240px;cursor:pointer;}
.dsh-nb-check{display:inline-flex;align-items:center;gap:7px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);cursor:pointer;}
.dsh-nb-check input{accent-color:var(--dsw-alias-brand-primary);}
.dsh-nb-validation{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dsh-nb-validation.isOk{color:var(--dsw-alias-state-success-primary);}
.dsh-nb-validation.isBad{color:var(--dsw-alias-state-error-primary);}
.dsh-nb-syncBox{display:grid;gap:8px;padding:10px 0 0;border-top:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-providerTop{display:flex;align-items:center;gap:10px;justify-content:space-between;}
.dsh-nb-providerHead{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-providerBadge.isOn{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);}
.dsh-nb-secretBadge{display:inline-block;margin-left:6px;padding:0 6px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary);font-size:10px;line-height:16px;font-weight:500;}
.dsh-nb-providerBadge{align-self:center;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-helpWrap{position:relative;display:inline-flex;align-items:center;}
.dsh-nb-helpBtn{width:16px;height:16px;padding:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:10px;line-height:14px;cursor:pointer;}
.dsh-nb-helpBtn:hover,.dsh-nb-helpBtn[aria-expanded='true']{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}
.dsh-nb-helpPop{position:absolute;left:0;top:calc(100% + 6px);z-index:5;width:280px;display:grid;gap:5px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv2);font-size:12px;line-height:18px;}
.dsh-nb-helpPop p{margin:0;color:var(--dsw-alias-label-secondary);}
.dsh-nb-helpLink{align-self:flex-start;padding:0;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;}
.dsh-nb-helpSection{display:grid;gap:4px;padding:10px 0;border-top:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-helpHeading{margin:0;font-size:13px;line-height:20px;font-weight:600;}
.dsh-nb-helpBody{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);white-space:pre-line;overflow-wrap:anywhere;}
.dsh-nb-checkWithHelp{display:flex;align-items:center;gap:7px;}
.dsh-nb-checkWithHelp>.dsh-nb-check{flex:0 1 auto;}
.dsh-nb-guideSection{display:block;padding:0;border-top:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-helpSummary{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 0;cursor:pointer;list-style:none;color:var(--dsw-alias-label-primary);}
.dsh-nb-helpSummary::-webkit-details-marker{display:none;}
.dsh-nb-helpSummary .dsh-nb-helpHeading{display:block;}
.dsh-nb-helpChevron{flex:none;font-size:11px;line-height:1;transition:transform 120ms ease;color:var(--dsw-alias-label-secondary);}
.dsh-nb-guideSection[open]>.dsh-nb-helpSummary .dsh-nb-helpChevron{transform:rotate(180deg);}
.dsh-nb-guide{display:grid;gap:8px;padding:0 0 16px;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-guideFit{margin:0;color:var(--dsw-alias-label-primary);}
.dsh-nb-guideHeading{margin:8px 0 0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);}
.dsh-nb-guideList,.dsh-nb-guideSteps,.dsh-nb-guideErrors{margin:0;padding-left:20px;display:grid;gap:6px;}
.dsh-nb-guideSteps>li{padding-left:2px;}
.dsh-nb-guideStepTitle{color:var(--dsw-alias-label-primary);}
.dsh-nb-guideStepText{margin:2px 0 0;}
.dsh-nb-guideInlineCode{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11.5px;overflow-wrap:anywhere;}
.dsh-nb-guideCode{margin:4px 0 0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11.5px;line-height:18px;overflow:auto;white-space:pre;}
.dsh-nb-guideTableWrap{overflow-x:auto;}
.dsh-nb-guideTable{width:100%;border-collapse:collapse;font-size:12px;line-height:18px;}
.dsh-nb-guideTable th,.dsh-nb-guideTable td{padding:6px 8px;border:.5px solid var(--dsw-alias-border-l1);text-align:left;vertical-align:top;overflow-wrap:anywhere;}
.dsh-nb-guideTable th{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font-weight:600;white-space:nowrap;}
.dsh-nb-guideTable tr{scroll-margin-top:8px;}
.dsh-nb-guideTable tr:target{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px;}
.dsh-nb-guideFieldName{color:var(--dsw-alias-label-primary);font-weight:600;}
.dsh-nb-guideError{padding-left:2px;}
.dsh-nb-guideErrorSymptom{color:var(--dsw-alias-label-primary);}
.dsh-nb-guideErrorLine{margin-top:2px;}
.dsh-nb-guideErrorLabel{display:inline-block;margin-right:4px;color:var(--dsw-alias-label-primary);font-weight:600;}
.dsh-nb-settingsFooter{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 24px;border-top:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);}
.dsh-nb-settingsStatus{flex:1;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-settingsFooterActions{display:flex;align-items:center;gap:8px;flex:none;}
.dsh-nb-settingsDiscard{position:absolute;inset:0;z-index:3;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);}
.dsh-nb-settingsDiscardPanel{width:min(380px,100%);padding:18px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-prominent);}
.dsh-nb-stateActions{display:flex;align-items:center;gap:8px;}
@media (max-width:760px){
.dsh-nb-settingsOverlay{padding:8px;}
.dsh-nb-settingsDialog{width:96vw;height:92vh;}
.dsh-nb-settingsBody{padding:14px;}
.dsh-nb-settingsPanel{max-width:none;}
.dsh-nb-settingsGrid{grid-template-columns:1fr;}
.dsh-nb-fieldGrid{grid-template-columns:minmax(0,1fr);}
.dsh-nb-settingsFooter{padding:10px 14px;}
.dsh-nb-settingsFooterActions{flex:1;justify-content:flex-end;}
}
.dsh-nb-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:40px;color:var(--dsw-alias-label-secondary);text-align:center;}
.dsh-nb-stateTitle{margin:0;font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary);}
.dsh-nb-stateText{margin:0;max-width:460px;font-size:13px;line-height:20px;overflow-wrap:anywhere;}
.dsh-nb-spinner{width:22px;height:22px;border:2px solid var(--dsw-alias-border-l1);border-top-color:var(--dsw-alias-brand-primary);border-radius:50%;animation:dsh-nb-spin .8s linear infinite;}
@keyframes dsh-nb-spin{to{transform:rotate(360deg)}}
.dsh-nb-conflict{flex:none;display:flex;align-items:center;gap:8px;padding:7px 18px;border-top:.5px solid var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;}
.dsh-nb-conflict span{flex:1;min-width:0;}
.dsh-nb-status{flex:none;display:flex;align-items:center;gap:14px;height:30px;padding:0 18px;border-top:.5px solid var(--dsw-alias-border-l1);font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-statusSpacer{flex:1;}
.dsh-nb-md{font-size:14px;line-height:1.75;overflow-wrap:break-word;}
.dsh-nb-md>*:first-child{margin-top:0;}
.dsh-nb-md h1,.dsh-nb-md h2,.dsh-nb-md h3,.dsh-nb-md h4,.dsh-nb-md h5,.dsh-nb-md h6{margin:1.4em 0 .55em;line-height:1.35;font-weight:600;}
.dsh-nb-md h1{font-size:22px;}
.dsh-nb-md h2{font-size:18px;}
.dsh-nb-md h3{font-size:16px;}
.dsh-nb-md h4{font-size:15px;}
.dsh-nb-md h5{font-size:14px;}
.dsh-nb-md h6{font-size:13px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-md p{margin:.7em 0;}
.dsh-nb-md a{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;}
.dsh-nb-md code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:.9em;background:var(--dsw-alias-markdown-inline-code);padding:1px 5px;border-radius:4px;}
.dsh-nb-md pre{margin:1em 0;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-markdown-code-block);overflow:auto;}
.dsh-nb-md pre code{display:block;padding:0;background:none;font-size:12.5px;line-height:1.6;white-space:pre;}
.dsh-nb-codeBlock{position:relative;}
.dsh-nb-codeBlock>pre{padding-right:42px;}
.dsh-nb-codeBlockTools{position:absolute;top:calc(1em + 5px);right:6px;display:flex;align-items:center;z-index:2;}
.dsh-nb-codeCopy{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:pointer;opacity:.82;}
.dsh-nb-codeCopy:hover{opacity:1;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-codeCopy:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsh-nb-codeCopy[data-state="copied"]{opacity:1;color:var(--dsw-alias-brand-primary);}
.dsh-nb-codeCopy[data-state="failed"]{opacity:1;color:var(--dsw-alias-state-warn-label);}
.dsh-nb-codeCopyStatus{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}
.dsh-nb-mermaidPreview{margin:0 0 1em;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);overflow-x:auto;}
.dsh-nb-mermaidPreview[hidden]{display:none;}
.dsh-nb-mermaidDiagram{display:flex;justify-content:center;min-width:0;}
.dsh-nb-mermaidDiagram svg{display:block;max-width:100%;height:auto;}
.dsh-nb-mermaidStatus{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;}
.dsh-nb-mermaidPreview[data-state="error"] .dsh-nb-mermaidStatus{color:var(--dsw-alias-state-warn-label);}
.dsh-nb-md blockquote{margin:1em 0;padding:2px 0 2px 14px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);}
.dsh-nb-md ul,.dsh-nb-md ol{margin:.7em 0;padding-left:1.5em;}
.dsh-nb-md li{margin:.25em 0;}
.dsh-nb-md li>ul,.dsh-nb-md li>ol{margin:.2em 0;}
.dsh-nb-md li.dsh-nb-taskItem{display:flex;align-items:flex-start;gap:8px;list-style:none;margin-left:-1.2em;}
.dsh-nb-md li.dsh-nb-taskItem input{margin:5px 0 0;accent-color:var(--dsw-alias-brand-primary);}
.dsh-nb-md .dsh-nb-taskBody{flex:1;min-width:0;}
.dsh-nb-md table{width:100%;margin:1em 0;border-collapse:collapse;font-size:13.5px;}
.dsh-nb-md th,.dsh-nb-md td{border:.5px solid var(--dsw-alias-border-l1);padding:6px 10px;vertical-align:top;}
.dsh-nb-md th{background:var(--dsw-alias-interactive-bg-hover);font-weight:600;}
.dsh-nb-md th{white-space:nowrap;}
.dsh-nb-md table{min-width:480px;}
.dsh-nb-md mark{background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent);color:inherit;border-radius:2px;padding:0 2px;}
.dsh-nb-md .column-resize-handle{position:absolute;right:-2px;top:0;bottom:-2px;width:4px;background-color:var(--dsw-alias-brand-primary);pointer-events:none;}
.dsh-nb-md.resize-cursor{cursor:ew-resize;}
.dsh-nb-moreWrap{flex:none;display:inline-flex;}
.dsh-nb-menu{position:fixed;z-index:10020;display:flex;flex-direction:column;gap:1px;padding:5px;max-height:min(70vh,440px);overflow-y:auto;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);font-size:13px;line-height:18px;}
.dsh-nb-menuItem{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}
.dsh-nb-menuItem:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-menuItem:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px;}
.dsh-nb-menuItem.isOn{color:var(--dsw-alias-brand-primary);}
.dsh-nb-menuItem:disabled{opacity:.4;cursor:default;}
.dsh-nb-menuGlyph{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);}
.dsh-nb-menuItem.isOn .dsh-nb-menuGlyph{color:var(--dsw-alias-brand-primary);}
.dsh-nb-menuLabelText{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-menuShortcut{flex:none;margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1;letter-spacing:.02em;white-space:nowrap;}
.dsh-nb-menuCheck{flex:none;margin-left:auto;}
.dsh-nb-menuSep{height:1px;margin:4px 6px;background:var(--dsw-alias-border-l1);}
.dsh-nb-menuColorBlock{padding:4px 4px 2px;}
.dsh-nb-menuSubLabel{padding:2px 4px 5px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-swatches{display:flex;flex-wrap:wrap;gap:6px;padding:0 4px 4px;}
.dsh-nb-swatch{width:20px;height:20px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:50%;cursor:pointer;}
.dsh-nb-swatch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsh-nb-swatch.isOn{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}
.dsh-nb-menuReset{display:block;width:100%;height:26px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;text-align:left;cursor:pointer;}
.dsh-nb-menuReset:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dsh-nb-md hr{margin:1.6em 0;border:0;border-top:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-md img{max-width:100%;border-radius:6px;}
.dsh-nb-md del{color:var(--dsw-alias-label-secondary);}
.dsh-nb-home{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable;padding:0 clamp(24px,4vw,48px) 48px;display:flex;}
.dsh-nb-homeInner{box-sizing:border-box;width:100%;max-width:640px;margin:0 auto;padding-top:40px;}
html[data-platform='darwin'] .dsh-nb-homeInner{padding-top:calc(40px + var(--dsh-frame-top-clearance,0px));}
.dsh-nb-homeIcon{display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;margin-bottom:16px;border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);}
.dsh-nb-homeTitle{margin:0 0 8px;font-size:20px;line-height:28px;font-weight:600;}
.dsh-nb-homeText{margin:0 0 8px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary);max-width:52ch;}
.dsh-nb-hint{margin:6px 0 0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-storageHint{max-width:56ch;}
.dsh-nb-homeActions{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 8px;}
.dsh-nb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;}
.dsh-nb-btn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-btn:disabled{opacity:.45;cursor:default;}
.dsh-nb-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:500;}
.dsh-nb-btn-danger{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 50%,transparent);color:var(--dsw-alias-state-error-primary);}
.dsh-nb-btn-danger:hover:enabled{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);}
.dsh-nb-recent{margin-top:26px;}
.dsh-nb-sectionTitle{margin:0 0 8px;font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary);}
.dsh-nb-recentList{list-style:none;margin:0;padding:0;display:grid;gap:2px;}
.dsh-nb-recentItem{display:grid;gap:2px;box-sizing:border-box;width:100%;padding:10px 12px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;}
.dsh-nb-recentItem:hover{background:var(--dsw-alias-interactive-bg-hover);}
.dsh-nb-recentTitle{font-size:13.5px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-recentExcerpt{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dsh-nb-recentMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}
.dsh-nb-overlay{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1);}
.dsh-nb-dialog{box-sizing:border-box;width:min(420px,100%);padding:20px;border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent);}
.dsh-nb-dialogTitle{margin:0 0 8px;font-size:16px;line-height:24px;font-weight:600;}
.dsh-nb-dialogBody{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;}
.dsh-nb-dialogActions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px;}
.dsh-nb-toast{position:absolute;left:50%;bottom:44px;transform:translateX(-50%);z-index:25;max-width:70%;padding:7px 14px;border-radius:16px;background:var(--dsw-alias-toast-bg);color:var(--dsw-alias-toast-label);font-size:12px;line-height:18px;box-shadow:var(--dsw-shadow-lv2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dsh-nb-downloadToast{position:absolute;left:50%;bottom:44px;transform:translateX(-50%);z-index:26;display:flex;align-items:center;gap:10px;width:max-content;max-width:min(78%,720px);box-sizing:border-box;padding:8px 10px 8px 14px;border-radius:12px;background:var(--dsw-alias-toast-bg);color:var(--dsw-alias-toast-label);font-size:12px;line-height:18px;box-shadow:var(--dsw-shadow-lv2);}
.dsh-nb-downloadToastText{min-width:0;overflow-wrap:anywhere;}
.dsh-nb-downloadToastAction{flex:none;padding:3px 9px;border:0;border-radius:6px;background:rgba(255,255,255,.16);color:inherit;font:inherit;cursor:pointer;}
.dsh-nb-downloadToastAction:hover{background:rgba(255,255,255,.26);}
}
@media (max-width:760px){
.dsh-nb-page{flex-direction:column;}
.dsh-nb-treePane{width:100%;max-width:none;border-right:0;border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-treeResizer{display:none;}
.dsh-nb-rail{flex-direction:row;justify-content:flex-start;width:100%;height:36px;padding:4px 10px;border-right:0;border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-tree{width:100%;max-height:42%;border-right:0;border-bottom:.5px solid var(--dsw-alias-border-l1);}
.dsh-nb-treeHead{padding-top:10px;}
html[data-platform='darwin'] .dsh-nb-treeHead{padding-top:calc(10px + var(--dsh-frame-top-clearance,0px));}
.dsh-nb-editorHead{padding-top:10px;}
html[data-platform='darwin'] .dsh-nb-editorHead{padding-top:10px;}
.dsh-nb-editorMeta{display:none;}
.dsh-nb-sourceToggle span{display:none;}
.dsh-nb-prose{padding:12px 16px 32px;}
.dsh-nb-sourceArea{margin:0 12px 12px;}
.dsh-nb-homeInner{padding-top:12px;}
html[data-platform='darwin'] .dsh-nb-homeInner{padding-top:12px;}
}
`;

    /* ------------------------------------------------------------------ */
    /* Registration                                                        */
    /* ------------------------------------------------------------------ */

    function NotebookIcon({ size, active }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('rect', { x: 4.4, y: 3, width: 15.2, height: 18, rx: 2.6, stroke: 'currentColor', strokeWidth: 1.8 }),
        h('path', { d: 'M8.4 3v18', stroke: 'currentColor', strokeWidth: 1.8 }),
        h('path', {
          d: 'M11.6 8.2h4.9M11.6 12h4.9M11.6 15.8h3.3',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          opacity: active ? 1 : 0.82,
        }),
      );
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en, zh, 'zh-TW': zhTW }), 'notebook: dictionaries');
      const t = ctx.locale.bind(NS);
      const store = createNotebookStore(ctx, t);
      store.setSeedText({ untitledNote: t('untitledNote'), untitledFolder: t('untitledFolder') });
      ctx.effect(() => {
        void store.init({
          noteTitle: t('welcomeTitle'),
          content: t('welcomeContent'),
        });
        return () => store.dispose();
      }, 'notebook: storage');
      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ notebook: store }),
          },
          NotebookPage,
        ),
      );
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 30,
            locale: NS,
            label: () => t('panel'),
          },
          NotebookIcon,
        ),
      );
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply,
    };
}

export default createPlugin();
