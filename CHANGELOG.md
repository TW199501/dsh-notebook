# Changelog

本專案依語意化版本；版本 tag 為 `v<package.json version>`。更早版本的完整說明在 [GitHub Releases](https://github.com/TW199501/dsh-notebook/releases)。

## [1.10.0] — 2026-12-30

### 新功能與改善

- **儲存設定後立即同步**：按下「儲存設定」且同步已啟用時，Host 會在背景立即執行一次雙向同步；設定彈窗可照常關閉，失敗（包含 provider 載入失敗）會記在同步狀態的 `lastError`。同步來源設為 `off` 時不觸發，並停止自動 pull 的計時器。
- **每 60 秒自動 pull 遠端**：同步啟用時，Host 每 60 秒執行一次 `pull`，把遠端新增／更新的筆記寫入本機，並在遠端刪除且本機該檔未改動時移除本機檔案；本機已修改的檔案不會被遠端刪除覆蓋。Client 既有的 2 秒目錄輪詢會刷新筆記列表與目前開啟的筆記。`SyncManager` 新增 `startAutoPull()`／`stopAutoPull()`，`dispose()` 會清除 timer；間隔常數 `AUTO_PULL_INTERVAL = 60000`，建構子可用 `pullIntervalMs` 注入（測試用）。
- **修正 pull 方向的安全性**：原本 `pull` 在「本機筆記已刪除、遠端檔案未變」時會呼叫 `removeRemote`，定期 pull 可能因此刪掉遠端筆記；現在 pull 會略過這個情況，不推送本機修改、也不把本機刪除套到遠端。雙向同步（本機存檔觸發、儲存設定、手動「立即同步」）仍照原本語意鏡像刪除與產生衝突副本。
- 既有行為保留：開啟筆記本時 pull、本機存檔後 30 秒 debounce 雙向同步、手動「立即同步」。

### 測試與文件

- `tools/check-sync.mjs` 新增：pull 套用遠端更新／新增、遠端刪除只移除未改動的本機檔、保留本機已修改的檔案、不推送本機修改、不把本機刪除套到遠端、之後的雙向同步仍會鏡像刪除；自動 pull timer 會依週期拉取遠端新增、`stopAutoPull()` 後停止、provider 為 `off` 時不啟動。
- `tools/check-host.mjs` 新增：`settings.write` 啟用同步時呼叫 `startAutoPull()` 與立即的 `now('both')`、再次儲存設定會再同步一次、設為 `off` 時呼叫 `stopAutoPull()`（以 stub 隔離網路）。
- `CI=true pnpm check` exit 0：17 組全部 ok（含 `check-pack` 25 files）。
- 以模擬 provider 與 Host stub 驗證同步邏輯；尚未用真實 GitHub 帳號對網路同步做端對端測試。
- README、三語 locale 與 CHANGELOG 更新；版本 `1.9.0` → `1.10.0`。

## [1.9.0] — 2026-12-29

### 新功能與改善

- **Mermaid 貼上自動辨識**：在 WYSIWYG 編輯器貼上裸 Mermaid（第一行是圖表類型、至少兩個內容行，允許 front matter 與 `%%` 註解）、沒有語言但內容像 Mermaid 的 fenced block（```` ``` ```` 或 `~~~`），或已標 `mermaid` 的 fence，會自動轉成 `mermaid` 程式碼區塊並渲染 SVG；不用再手動補 fence。
- 游標在沒有語言的 code block 內、且該區塊是空的或整段內容被選取時，貼上 Mermaid 會在同一個 transaction 換成貼上的內容並把語言標成 `mermaid`。貼在一般程式碼中間、已標成其他語言（如 `js`、`yaml`）的區塊不轉換；明確標成其他語言的 fence，以及前後有散文的混合 Markdown，也留給原有貼上流程。
- 偵測規則比對 Mermaid 圖表類型（flowchart／graph、sequenceDiagram、classDiagram、stateDiagram、erDiagram、gantt、pie、journey、mindmap、timeline、gitGraph、C4、quadrantChart 等），單行關鍵字與以「flowchart diagrams are useful.」開頭的散文不誤判。
- 新增 `src/mermaid-detect.js`（`looksLikeMermaidSource`、`mermaidMarkdownForPastedText`、`tryPasteMermaidIntoCodeBlock`）。這是自訂實作，不使用 TipTap 的 Diagrams 擴充（Pilot／Alpha、私有 registry 的付費套件），也不解析 draw.io／BPMN 或 spreadsheet 資料。

### 測試與文件

- 新增 `tools/check-mermaid-paste.mjs`（納入 `pnpm check`）：裸 Mermaid 多種圖類、單行／散文不誤判、無語言與已標 mermaid 的 backtick／tilde fence、明確其他語言與混合 Markdown 不轉換、front matter、CRLF。
- `tools/check-mermaid.mjs` 新增偵測後 Markdown 插入後渲染，以及貼入空無語言 code block、整段選取取代的 transaction；貼在內容中間或已標其他語言的區塊不轉換。
- `CI=true pnpm check` exit 0：17 組全部 ok（含 `check-pack` 25 files、1,244,463 bytes）。
- 在 DSH 0.4.0-rc.1／macOS 實機：暫存 `Mermaid 貼上測試.md` 以系統剪貼簿＋Cmd+V 貼上裸 `flowchart LR` 與沒有語言的 fenced flowchart（含中文節點），兩者都自動變成 `mermaid` 區塊並渲染 SVG；存檔 Markdown 是 ` ```mermaid ` fence。截圖在 `dsh-notebook-ui-verify-1.9.0/`。驗證後暫存筆記已刪除，筆記數回到 18。
- README、tools/README、三語 locale 與 CHANGELOG 更新；版本 `1.8.0` → `1.9.0`。

## [1.8.0] — 2026-12-29

### 新功能與改善

- **Mermaid 圖表自動渲染**：WYSIWYG 編輯器中語言為 `mermaid` 的 fenced code block 會在原始碼下方自動顯示 Mermaid 渲染的 SVG；原始碼仍可編輯、複製，Markdown 存檔格式不變。非 `mermaid` 的程式碼區塊不受影響。
- 編輯 mermaid 區塊後 debounce 400ms 才重繪，並用 token 丟棄過期結果；多個區塊的渲染透過佇列序列化，避免 Mermaid 共用渲染狀態衝突。載入中／成功／錯誤各有 `data-state`，錯誤會顯示「Mermaid 圖表渲染失敗」與解析訊息。
- 使用 Mermaid 13 的 `render(id, source)` API；初始化為 `securityLevel: 'strict'`、`suppressErrorRendering: true`、`startOnLoad: false`，並依 DSH 的 `body[data-ds-dark-theme]` 選 `dark` 或 `default` 主題。渲染後清除 Mermaid 留下的暫存 DOM。
- `src/mermaid-render.js` 動態 import `mermaid@13.0.0`（新增 devDependency，已納入 client bundle；沒有 CDN／網路請求）。client bundle 約從 0.78 MiB 增至 3.31 MiB；只有 mermaid 區塊會觸發實際渲染。
- `src/code-block-view.js` 的 NodeView 加入 Mermaid 預覽容器、loading/ready/error 狀態與三語 locale（`mermaidLabel`／`mermaidLoading`／`mermaidError`）；預覽是 `contentEditable=false`，不影響原本的複製按鈕。

### 測試與文件

- 新增 `tools/check-mermaid.mjs`（納入 `pnpm check`）：只有 mermaid 語言會呼叫 renderer、SVG 插入、role/aria、錯誤訊息、編輯後 400ms debounce 重繪、語言切換；以假 renderer 測 NodeView 接線，實際 Mermaid 引擎在 DSH 實機驗證。
- `pnpm check` exit 0（加入 check-mermaid 後全部通過）。
- 在 DSH 0.4.0-rc.1／macOS 實機：建立暫存 `Mermaid 預覽測試.md`（fence 語言為 `mermaid`），看到 SVG flowchart 自動渲染在程式碼下方（AX tree 為 `AXImage description="Mermaid 圖表"`）；驗證後已刪除，筆記總數回到 17。原本 `未命名筆記 (3)` 的 fence 實際是 `yaml`，依設計不渲染。截圖在 `dsh-notebook-ui-verify-1.8.0/`。
- README、tools/README、三語 locale 與 CHANGELOG 更新；版本 `1.7.0` → `1.8.0`。

## [1.7.0] — 2026-12-29

### 新功能與改善

- **程式碼區塊複製按鈕**：每個程式碼區塊右上角新增複製 icon；點擊後只複製該區塊的純文字（不含 Markdown 圍欄與語法樣式），成功時 icon 變成勾勾、`aria-label`／`title` 改為「已複製程式碼」、`role="status"` 的 live region 同步公告；約 1.6 秒後回到複製狀態。若 async Clipboard API 被拒，會用 textarea＋`document.execCommand('copy')` fallback；兩者都失敗時顯示「複製程式碼失敗」。
- **自訂 `codeBlock` NodeView**：新增 `src/code-block-view.js`，以 `CodeBlock.extend` 包裝並保持標準 `codeBlock` 節點名稱、command、快捷鍵與 Markdown round-trip。`StarterKit` 的內建 `codeBlock` 關閉，改掛這個 NodeView；按鈕有 `contentEditable=false`、`stopEvent` 與 `ignoreMutation`，不會被當成文件內容。
- **共用純文字剪貼簿 helper**：`src/clipboard.js` 新增 `writeTextToClipboard()`，優先 `navigator.clipboard.writeText()`、被拒時 fallback 到選取的 textarea＋`execCommand('copy')`，並回傳實際使用的方法供測試。
- 三語 locale 新增 `codeBlockCopy`／`codeBlockCopied`／`codeBlockCopyFailed`；新增 devDependency `@tiptap/extension-code-block@3.35.3`（與其他 TipTap 套件同版本）。

### 測試與文件

- 新增 `tools/check-code-block-copy.mjs`（納入 `pnpm check`）：NodeView 按鈕與 `<pre><code>` contentDOM、`contenteditable=false`／`aria-label`、只複製程式碼區塊純文字、勾勾狀態、1.6 秒回到 idle、`execCommand('copy')` fallback、失敗提示與 Markdown round-trip。
- `pnpm check` exit 0（check-code-block-copy 與既有檢查全部通過）。
- 在 DSH 0.4.0-rc.1／macOS 實機：開啟 `未命名筆記 (3)`，程式碼區塊右上角顯示複製 icon；點擊後變勾勾，`pbpaste` 的 1316 字元與該 fenced block 內容逐字相同，約 1.6 秒後回到複製 icon。截圖在 `dsh-notebook-ui-verify-1.7.0/`。
- README、tools/README、三語 locale 與 CHANGELOG 更新；版本 `1.6.0` → `1.7.0`。

## [1.6.0] — 2026-12-20

### 新功能與改善

- **表格右鍵選單最上方加入「剪下／複製／貼上／純文字貼上」**，以分隔線與原本的列／欄操作分開；快捷鍵提示依作業系統顯示（macOS `⌘X`／`⌘C`／`⌘V`／`⌘⇧V`，其他系統 `Ctrl+X`／`Ctrl+C`／`Ctrl+V`／`Ctrl+Shift+V`），並新增剪下、貼上圖示。
- 文字選取可直接從右鍵選單剪下／複製：右鍵點在選取範圍內時保留原本的文字選取（以前會被縮成點擊位置的游標），讓「剪下／複製」可用；沒有非空選取時兩個項目停用。
- 多格 `CellSelection` 複製透過 `EditorView.serializeForClipboard` 取得與 ProseMirror 原生 copy 相同的 HTML（保留 `data-pm-slice` 與表格結構），純文字口味另外轉成 TSV（Tab 分隔欄、換行分隔列），貼到 Excel／Google Sheets／Numbers 或 HTML 表格都對齊。
- 多格剪下先複製再 `deleteSelection()`：只清空所選儲存格的內容，列與欄的數量不變。
- 多格貼上沿用 ProseMirror 的 `paste` 事件流程（`transformPasted`、`tableEditing` 的 `handlePaste`）：從目前儲存格開始填入，多出的範圍照原本表格行為處理。「純文字貼上」使用 `EditorView.pasteText`（preferPlain），丟掉格式只留文字。
- 新增共用 helper `src/clipboard.js`：`clipboardShortcut`、`clipboardMenuDisabled`、`serializeClipboardPayload`、`writeClipboardPayload`、`readClipboardPayload`、`dispatchPasteEvent`、`copyEditorSelection`、`cutEditorSelection`、`pasteFromClipboard`。
- 剪貼簿讀取失敗或內容是空的時候不會默默無反應：「貼上」會顯示「無法讀取剪貼簿，請改用 ⌘V 貼上。」或「剪貼簿是空的，請改用 ⌘V 貼上。」；寫入失敗也有提示。

### Harness 剪貼簿實測

- DSH 0.3.0-rc.4 未提供外掛可用的宿主端文字剪貼簿 API：桌面版 main process 只有 `clipboardImageRead` 的 IPC，權限 handler 對非 media 權限回 true；因此使用 `navigator.clipboard.write()`（同時寫 `text/html`、`text/plain`）與 `navigator.clipboard.read()`。
- **document 有焦點時**：實測 async Clipboard API 可寫入 HTML（原始 `data-pm-slice`）與純文字，`read()` 也能取回 HTML＋純文字；複製 3 個儲存格再於另一列「貼上」會從目前儲存格填入三個欄位，第 4 欄保留。
- **document 失焦時**（自動化以 window-directed 點擊操作）：`clipboard.write()` 拋 `NotAllowedError: Document is not focused.`，改用 `document.execCommand('copy')` fallback 仍可寫入 macOS 剪貼簿的 HTML 與純文字；`clipboard.read()` 被拒時畫面顯示請改用 ⌘V 的提示。真實使用者點在已聚焦的編輯器上時走 async API；一旦被拒或失焦仍會看到明確提示，不會靜默失敗。
- 表格以外按右鍵維持 DSH／原生選單（`openTableMenu` 只在 `td, th` 攔截），沒有另外的自訂選單需要補。

### 測試與文件

- 新增 `tools/check-clipboard.mjs`（納入 `pnpm check`）：快捷鍵文案、無選取時剪下／複製停用、單格文字複製貼上、多格 table→table、TSV 純文字、多格剪下後列欄數不變、純文字貼上不留 mark、空白／被拒剪貼簿 reason。
- README、locale 版本、tools/README 與 CHANGELOG 更新；版本 `1.5.0` → `1.6.0`。
- 在 DSH 0.3.0-rc.4 實機操作與截圖：新選單版面（無選取時剪下／複製反灰）、文字選取複製、多格複製、多格貼上、多格剪下、純文字貼上。

## [1.5.0] — 2026-12-20

### 新功能與改善

- 同步 `@tiptap/*` 3.35.2 → 3.35.3（PR #19），以 3.35.3 重新建置 `lib/client.js`。
- **儲存設定 → 設定說明**：把本地、Google 雲盤、GitHub、WebDAV、S3 改成可折疊的完整教學。每種方式都有「適合誰／事前準備／逐步設定／欄位填寫範例表／常見錯誤」，並提供：
  - 本地：macOS `~/Documents/Notes`、Windows `D:\Notes`、`~` 的意義、`dsh-notebook` 子資料夾與 dsh-learning-tutor 共用根目錄的說明。
  - GitHub：Private repo、Fine-grained token 的建立路徑（Contents: Read and write；選用 Actions: Read and write）、分支／路徑前綴與公開倉庫的風險。
  - Google 雲盤：Google Cloud Console 建專案、Drive API、OAuth 同意畫面、OAuth 用戶端、`https://developers.google.com/oauthplayground` 的 redirect URI 與取得 refresh token；說明 Testing 七天失效與 Publish app。
  - WebDAV：Nextcloud、Synology NAS、堅果雲的 URL 與應用程式密碼範例。
  - S3：AWS S3、Cloudflare R2、MinIO 的 Endpoint／Region 範例，以及只給該 bucket 與 prefix 的最小 IAM 權限。
  - 每個表單欄位旁的 `?` 直接跳到教學中對應欄位的說明列；每個欄位一列「欄位 → 範例值 → 說明」。
- **編輯區行寬**：改為下拉選擇「自動（auto）」或「自訂 px」，新使用者預設為 auto。auto 跟隨編輯區寬度，大螢幕以 1040px 為閱讀上限（不再固定 780px）；自訂保留 480–1200px。舊版儲存的 720（1.4.0 程式預設）與 780（舊介面顯示值）會自動遷移成 auto；其他自訂數字保留。以 `notes.lineWidthMode` 區分已明確選過的模式。
- **關於 → TipTap 更新**：新增「立即更新並發版」按鈕。按下前顯示確認視窗（目前版本 → 目標版本、會更新／重建／檢查／開 PR 到 dev，不會直接發版）。觸發時依序嘗試本機已登入的 `gh workflow run`、已儲存的 GitHub token（Actions: Read and write）、最後開啟 GitHub Actions 頁面手動 Run workflow；觸發後會顯示等待／執行中／成功／失敗狀態與該次 run 的連結。無新版本時按鈕停用並顯示「已是最新版本」。手動按鈕與每週排程共用 `.github/workflows/update-editor.yml`。
- **下載 .md**：不再用瀏覽器的 anchor download，改由 Host 寫到作業系統 Downloads 資料夾（`os.homedir()`；macOS/Linux `~/Downloads`、Windows 使用者的 Downloads）。檔名用筆記標題＋`.md`，過濾不能當檔名的字元、避免 Windows 保留名稱；同名時依序加 ` (1)`、` (2)`，不覆蓋。完成提示顯示完整路徑並提供「在 Finder／檔案總管中顯示」按鈕；Downloads 不存在、不是資料夾或不可寫時顯示明確錯誤。

### 相容性與移轉

- `notes.lineWidth` 由數字擴充為搭配 `notes.lineWidthMode: 'auto' | 'custom'`；舊資料沒有 `lineWidthMode` 時視為舊版：720／780 改為 auto，其餘數字改為 custom。明確寫入 `lineWidthMode: 'custom'` 的 780 不會再被移轉。
- 無新增執行期相依；仍以 `lib/client.js` 預先打包。DSH Host 程式有變更，更新後需重啟 DSH（或重新載入外掛）才會載入。

### 修正

- 修正 `update-editor.yml` 在 pnpm 11 的 `ERR_PNPM_IGNORED_BUILDS`（CI 未核准 esbuild 的安裝腳本）：改以 `pnpm install --no-frozen-lockfile --ignore-scripts` 安裝；esbuild 的原生執行檔來自 optional dependency，`node build.mjs` 不受影響。另外 repo 的 GitHub Actions 設定已開啟 **Allow GitHub Actions to create and approve pull requests**，否則 workflow 的 `GITHUB_TOKEN` 無法建立 PR。這兩項都是實機按「立即更新並發版」時發現的既有 workflow 設定問題。

### 測試與文件

- 新增 `tools/check-guides.mjs`：五份教學的欄位名稱、範例、欄位錨點與 `?` 對應；納入 CI。
- 新增 `tools/check-update.mjs`：gh、已儲存 token、手動頁面三條路徑、狀態輪詢與 host RPC 防護（全部用 fake，不會實際觸發 workflow）；納入 CI。
- 新增 `tools/check-ui.mjs`：用 happy-dom＋真的 React 載入 bundle，開啟設定視窗、從欄位 `?` 跳到教學列、切換行寬 auto／自訂，並用假 RPC 驗證更新確認、queued 狀態、run 連結、success 輪詢與下載提示／顯示檔案位置按鈕。
- `tools/check-host.mjs`：預設行寬改為 auto、720／780 舊值移轉、自訂值保留、Downloads 寫入／同名遞增／缺資料夾錯誤。
- README、locale 版本與 CHANGELOG 更新；版本 `1.4.0` → `1.5.0`。README 的執行環境說明更新為 DeepSeek Harness `0.3.0-rc.4`／React `19.3.1`。

## [1.4.0] — 2026-12-15

- 完整 TipTap 工具列與「更多」選單、表格右鍵與合併／分割（合併格以 HTML 儲存）。
- 筆記預設設定（含範本）、TipTap 更新檢查。
- AI 優化筆記與 AI 整理資料夾（先預覽再套用）與小老師資料夾 AI 唯讀保護。

## [1.3.2] — 2026-12-14

- 貼上原始碼時自動包成單一 fenced code block；Markdown 原始碼模式保留格式化工具列。

## [1.3.1] — 2026-12-12

- 啟用時預先解析已儲存的 Notebook 根目錄，修正 dsh-learning-tutor 在首次開啟筆記本頁前存錯資料夾。

## [1.3.0] — 2026-12-12

- 檔案化 Markdown 儲存、儲存設定、GitHub／Google Drive／WebDAV／S3 同步。
- ripgrep 與可重建的 SQLite FTS5 全文搜尋；Host `notebook` 服務供 dsh-learning-tutor 讀取根目錄。

## [1.2.2] — 2026-12-11

- 修正純文字 Markdown 貼上解析；保留富文本格式。

## [1.2.1] — 2026-12-11

- 工具列與圖示按鈕的主題化 tooltip；CI 升級 Node 24 與 Actions v7。

## [1.2.0] — 2026-12-11

- 編輯器改為 TipTap 3 所見即所得（仍以 Markdown 儲存）；新增 Markdown 原始碼模式、自製工具列與 TipTap 更新流程。

## [1.1.0] — 2026-12-11

- 筆記本目錄可收合成窄條、可拖曳調整寬度；窄視窗改為上下堆疊。
