# 筆記本（DeepSeek Harness 外掛）

[![check](https://github.com/TW199501/dsh-notebook/actions/workflows/check.yml/badge.svg)](https://github.com/TW199501/dsh-notebook/actions/workflows/check.yml)

在 DeepSeek Harness 左側欄加入 **筆記本** 入口：用資料夾整理 Markdown 筆記，筆記就是磁碟上的 `.md` 檔、資料夾就是目錄。以 [`TipTap`](https://github.com/ueberdosis/tiptap)（ProseMirror 的所見即所得編輯器）直接編輯——點筆記就像在文件上打字，工具列提供完整的 Markdown 格式（粗斜體、底線、標題 H1–H6、對齊、螢光筆、文字顏色、上下標、清單、待辦、引用、程式碼、表格、連結、圖片、復原／重做與全螢幕）；另保留 Markdown 原始碼模式。支援以目前 DSH 對話模型（或「儲存設定 → 筆記」指定的可用模型）預覽並套用 **AI 優化筆記** 與 **AI 整理資料夾**，小老師的「學習問答」資料夾對 AI 唯讀。

- 版本 `1.10.0`：**同步更即時**：儲存設定時若同步已啟用，會立即雙向同步一次；Host 每 60 秒自動 pull 遠端的新增、更新與刪除。另外包含 1.9.0 的 **Mermaid 貼上自動辨識**（裸 Mermaid、沒有語言的 fence，或貼入沒有語言的 code block 時自動變成 `mermaid` 區塊並渲染；Mermaid 13 已內嵌，不需 CDN）。
- 以 DeepSeek Harness `0.3.0-rc.4` 的 Web 用戶端模組表建置（頁面提供 React 19.3.1 與 react-dom）；bundle 已預先打包並提交，安裝時**不需要**建置、不安裝執行期相依、也沒有安裝腳本。
- 筆記與資料夾存在本機磁碟（預設 `$DSH_HOME/notebook/notes`）的 Markdown 檔與目錄；Host 半提供 `/notebook` RPC，Client 透過已認證的 connection 通道讀寫。

## 功能

- **檔案化儲存**：資料夾＝目錄、筆記＝`<標題>.md`；Host 負責路徑安全、原子寫入、同名處理與樂觀鎖（sha256）。
- **資料夾樹**：新增資料夾／子資料夾、重新命名、刪除（含內容確認）、展開收合、搜尋；目錄欄可一鍵收成窄條，讓編輯區變寬，也能拖曳右側分隔線調整寬度（雙擊分隔線回到預設 272px）。收合狀態與寬度會記住。
- **Markdown 筆記**：新增、重新命名、刪除；把筆記拖到資料夾（或根層）即移動。
- **TipTap 所見即所得編輯器**：粗體、底線、斜體、刪除線、標題（H1–H3 直接顯示，H4–H6 在「更多」選單）、引用、無序／有序／待辦清單、行內程式碼、程式碼區塊、分隔線、表格、連結、圖片網址、復原／重做、全螢幕。**「更多」選單**另有對齊（左／中／右／兩端）、螢光筆、文字顏色、上標／下標與清除格式。工具列與圖示按鈕都有主題化的 tooltip；右上角以圖示切換 Markdown 原始碼模式。
- **表格編輯**：表格可拖曳欄位邊界調整欄寬；在表格內按右鍵開啟選單，可新增列／欄（上／下、左／右）、刪除列／欄／表格、合併／分割儲存格、切換標題列。有合併儲存格（colspan／rowspan）的表格在 `.md` 中會以 HTML `<table>` 儲存（GFM 表格無法表達合併）；分割回一般儲存格後會再存回 Markdown 表格。 右鍵選單最上方另有 **剪下／複製／貼上／純文字貼上**：文字選取與多格 CellSelection 都支援；多格複製同時寫入 HTML 表格與 Tab／換行分隔的純文字（可直接貼到 Excel／Google Sheets／Numbers），多格剪下只清空所選儲存格、不刪列欄；貼上沿用 ProseMirror 的 paste pipeline。
- **表格右鍵剪貼簿與 Harness 權限**：DSH 0.3.0-rc.4 目前沒有提供外掛可用的宿主端文字剪貼簿 API，因此使用瀏覽器的 `navigator.clipboard`。`document` 有焦點時，`navigator.clipboard.write()`（同時寫入 `text/html` 與 `text/plain`）與 `read()` 實測可成功；document 失焦時，`write()` 會被拒並拋出 `NotAllowedError: Document is not focused.`，此時改用 `document.execCommand('copy')` fallback 仍可寫入剪貼簿（macOS 實測 HTML 與純文字皆有）。`read()` 被拒或剪貼簿是空的時候，畫面會顯示「無法讀取剪貼簿，請改用 ⌘V 貼上。」或「剪貼簿是空的，請改用 ⌘V 貼上。」，不會默默無反應；遇到這個提示時，請直接在編輯器按 ⌘V／Ctrl+V。
- **程式碼區塊複製**：每個程式碼區塊右上角有複製 icon；點一下只把區塊的純文字放進剪貼簿（不含 Markdown 圍欄或語法高亮），成功時 icon 變成勾勾並讓螢幕閱讀器收到「已複製程式碼」，約 1.6 秒後恢復；若 async Clipboard API 被拒會改用 `execCommand('copy')` fallback，兩者都失敗時顯示「複製程式碼失敗」。複製按鈕是自訂 `codeBlock` NodeView，使用共用 `src/clipboard.js`，不是 TipTap 的付費 UI 元件。
- **Mermaid 貼上自動辨識**：在 WYSIWYG 貼上裸 Mermaid（第一行是圖表類型、至少兩行，可含 front matter 與 `%%` 註解）、沒有語言但內容像 Mermaid 的 fenced block，或已標 `mermaid` 的 fence，會自動轉成 `mermaid` code block 並渲染；游標在沒有語言的程式碼區塊中，且該區塊是空的或整段內容被選取時，貼上 Mermaid 會把整個區塊標成 `mermaid`。貼在一般程式碼中間、明確標成其他語言（如 `js`、`yaml`）的區塊、散文與單行關鍵字都不會被轉換。偵測是自訂 `src/mermaid-detect.js`，不是 TipTap 的付費 Diagrams 擴充。
- **Mermaid 圖表**：語言為 `mermaid` 的 fenced code block 會自動在程式碼下方顯示 Mermaid 渲染的 SVG（原始碼、複製 icon 與 Markdown 存檔都不變）。編輯時 debounce 400ms、多個區塊會序列化渲染；Mermaid 以 `securityLevel: 'strict'` 初始化並跟隨 DSH 的淺／深色主題（`data-ds-dark-theme`）；語法錯誤會顯示「Mermaid 圖表渲染失敗」與解析訊息。Mermaid 13 已包進 client bundle（約 3.3 MiB、無 CDN／網路請求），只有 mermaid 區塊會觸發渲染。
- **筆記預設設定**：在「儲存設定 → 筆記」分頁可設定預設檢視模式（所見即所得／Markdown）、**AI 模型**、編輯區字級與行寬、自動儲存間隔、筆記排序（更新時間／標題）與新筆記範本（支援 `{{title}}`、`{{date}}`）。行寬預設是 **自動（auto）**：編輯區會跟隨窗格寬度（大螢幕上限 1040px）；切到「自訂 px」可輸入 480–1200px。舊版儲存的 720／780 會自動改為 auto，其他自訂值保留。「關於」區塊同時顯示外掛版本、TipTap 版本與更新控制。
- **AI 模型選擇**：在「儲存設定 → 筆記 → AI 模型」可選擇 AI 優化／整理要用的模型；預設是「跟隨對話視窗模型」。下拉選單比照對話窗左下的模型選擇樣式（可搜尋、依 provider 分組、目前項目打勾），而且**只列出目前登入或已設定的 AI 模型**；指定的 provider 之後若不再可用，AI 會退回使用對話視窗目前的模型。
- **自動儲存**：停止輸入後寫入，頁尾顯示「儲存中…／已儲存 HH:MM」、字元數與行數；工具列的儲存鍵與 `⌘S`／`Ctrl+S` 可立即寫入。
- **匯出**：複製整篇 Markdown、下載 `.md`。下載會用系統 API 取得使用者的 Downloads 資料夾（macOS／Linux `~/Downloads`，Windows 使用者的 Downloads），以筆記標題＋`.md` 命名並過濾不能當檔名的字元；同名時自動加 ` (1)`、` (2)`，不覆蓋。完成後顯示完整路徑和「在 Finder／檔案總管中顯示」按鈕；資料夾不存在或不可寫入時會顯示錯誤。
- **AI 輔助**：標題列（更新時間前）的兩個按鈕——**AI 優化筆記**（校對錯字、重排標題結構、修正格式、精簡摘要）與 **AI 整理資料夾**（建議建立資料夾、移動筆記、重新命名）。兩者都先顯示預覽（筆記以逐行 diff，整理以動作清單），按「套用」才寫入。模型預設沿用對話視窗左下方選的模型（DSH 的預設模型），也可在「儲存設定 → 筆記 → AI 模型」指定目前登入／可用的其他模型；不需要另外填 API key。AI 結果仍需你確認，套用時也會做版本衝突檢查。
- **小老師資料夾保護**：`學習問答` 及其子資料夾在左側樹以琥珀色＋鎖頭標示，AI 不可修改、移動、改名或刪除其中的檔案（提示詞與 Host 驗證都會擋下），但你仍可手動編輯。
- **介面語言**：英文、簡體中文、繁體中文（外掛管理頁、側欄與編輯器工具列；工具列是我們自己的元件，直接使用外掛字典）。
- **儲存設定**：齒輪開啟彈窗；本地分頁可瀏覽／輸入根目錄、驗證可寫性、建立 `dsh-notebook` 子資料夾、搜尋模式與索引狀態；Google／GitHub／WebDAV／S3 分頁可填寫憑證、測試連線、啟用同步。**設定說明**分頁把本地、Google 雲盤、GitHub、WebDAV、S3 做成可折疊的完整教學：每種都有適合誰、事前準備、逐步設定、欄位填寫範例表、常見錯誤；每個表單欄位旁的「?」會直接跳到對應欄位的說明列（zh-TW）。
- **雲端同步**：GitHub（私有／push 權限檢查）、Google Drive（OAuth refresh token）、WebDAV（PROPFIND／MKCOL／GET／PUT／DELETE）、S3 相容（SigV4）；本機存檔後約 30 秒 debounce 雙向同步、開啟筆記本時 pull、**儲存設定且同步啟用時立即雙向同步一次**、**每 60 秒自動 pull 遠端的新增、更新與刪除**，也可手動「立即同步」。定期自動 pull 只會把遠端的變更套到本機（遠端刪除只移除本機未改動的檔案），不會推送本機修改、也不會把本機刪除套到遠端；本機修改與刪除、以及衝突仍由雙向同步處理。衝突保留 local，remote 另存 `.conflict-<UTC>.md`。
- **搜尋**：預設 ripgrep（L1）；超過 2,000 篇可建 SQLite FTS5 trigram 索引（L2）；索引可刪、可重建，壞掉會自動退回 ripgrep。
- **主題**：跟隨 DSH 的淺色／深色主題，並以 `--dsw-alias-*` token 覆蓋編輯器配色。
- 沒有 CDN 或上傳後端：全螢幕用瀏覽器原生 Fullscreen API；Mermaid 圖表由內嵌 Mermaid 13 在 `mermaid` 區塊渲染（貼上自動辨識限常見純文字情況，不解析 draw.io／BPMN）；KaTeX、ECharts、程式碼語法高亮、圖片上傳不提供。圖片以網址插入。

## 安裝

### 方式 A：從 GitHub 安裝（推薦）

- **圖形介面**：外掛頁（側邊欄 Plugins）→ **新增外掛** → 在「包名或地址」貼上
  `https://github.com/TW199501/dsh-notebook`
- **命令列**：

  ```sh
  # 安裝已發佈的 1.10.0
  dsh plugin --profile desktop add github:TW199501/dsh-notebook#v1.10.0
  ```

  帶 tag 會固定在該版本；省略 `#<tag>` 則跟 `main` 最新內容（`main` 只從 `release` 快轉）。

  想完全固定也可以釘 commit：

  ```sh
  dsh plugin --profile desktop add github:TW199501/dsh-notebook#<40 字元 commit>
  ```

安裝後 `dsh.profile.bundles` 會列出此套件，重新載入頁面（必要時重啟桌面版）後，左側欄就會出現「筆記本」。

### 方式 B：本機目錄

```sh
dsh plugin --profile desktop add /absolute/path/to/dsh-notebook
```

目錄形式是 link 安裝，改檔即生效；改動 `src/` 後要重新 `node build.mjs`。

### 方式 C：打包成 tarball

```sh
pnpm pack            # 產生 dsh-notebook-1.10.0.tgz（內容由 package.json 的 files 決定）
dsh plugin --profile desktop add ./dsh-notebook-1.10.0.tgz
```

## 使用

1. 從左側欄點 **筆記本**（計算機圖示之後）。
2. 左欄是資料夾樹：**+** 新增筆記、資料夾圖示新增資料夾；兩者都建立在你目前選取的資料夾，或最上層。目錄標題右側的面板圖示可把目錄收成窄條，再按左側窄條的圖示展開；拖曳目錄右緣可調整寬度。齒輪開啟「儲存設定」。
3. 新筆記會選取標題，輸入標題後按 Enter 進入編輯器。
4. 直接在渲染後的內容上編輯。工具列提供粗斜體、底線、標題、清單、待辦、引用、程式碼、表格、連結、圖片網址、復原／重做、全螢幕與更多格式；右上角圖示可切到 Markdown 原始碼模式（仍保留格式化工具列），套用後重新渲染。在表格內按右鍵可增刪行列與合併儲存格。
5. 標題列「更新於」前面有兩個 AI 按鈕：「AI 優化筆記」可選校對／重排結構／修正格式／精簡摘要；「AI 整理資料夾」會提出整理方案。兩者都會先開預覽，確認後才套用；預設使用對話視窗左下方所選的模型，也可在「儲存設定 → 筆記 → AI 模型」改選目前可用的模型（可搜尋、依 provider 分組的清單）。
6. 從別處複製純文字 Markdown 貼上時，只要內容看起來像 Markdown（多行，或含標題／清單／程式碼／表格等語法），會自動解析成所見即所得；從瀏覽器複製的富文本（含 HTML）則保留原本格式。
7. 停止輸入後自動儲存（存回 Markdown）；頁尾顯示狀態與字數。`⌘S`／`Ctrl+S` 可立即寫入。Markdown 原始碼模式按「套用」也會立即儲存。
8. 滑過列可看到操作：資料夾有新增筆記／重新命名／刪除，筆記有刪除；刪除前會確認。
9. 搜尋欄搜尋標題與內文，結果顯示資料夾路徑；在搜尋欄按 Escape 清除。
10. 標題右側可複製 Markdown、下載 `.md`、刪除筆記（AI 按鈕在更新時間前）。下載會存到作業系統的 Downloads 資料夾，完成提示會顯示完整路徑；按提示上的「在 Finder／檔案總管中顯示」可打開所在位置。

## 更新與移除

```sh
dsh plugin --profile desktop remove dsh-notebook
dsh plugin --profile desktop add github:TW199501/dsh-notebook#v<新版本>
```

移除後側欄入口消失，但筆記仍留在磁碟的儲存根目錄；重新安裝並指向同一個根目錄即可看到。

## 限制

- 筆記存在 Host 指定的本機資料夾（預設 `$DSH_HOME/notebook/notes`）；換資料夾請用「儲存設定」。第一次升級會把既有 `dsh.notebook.v1` 的筆記匯入一次，舊 key 保留。
- Host 半沒有 HMR：更新外掛的 Host 程式（`index.js`、`host/`）後需要重啟 DSH；Client UI 才會熱更新。
- 雲端同步以 `fetch` 直接呼叫各家 API；GitHub／WebDAV／S3 用本機 mock server 測過協定，Google 需要你自己的 OAuth Client ID／Secret／refresh token，且 Service Account 尚未提供。S3 目前採 path-style、SigV4；尚未對真實 AWS／R2／MinIO 做端對端測試。
- 機密優先寫入 `ctx.credentials`；不可用時退回環境變數，最後才是 `$DSH_HOME/notebook/secrets.json`（0600）。UI 只顯示已設定／未設定，不提供「清除機密」按鈕。
- AI 功能使用「儲存設定 → 筆記 → AI 模型」指定的模型；未指定時跟隨 DSH 對話視窗目前的模型選擇，尚未有可用模型時按鈕會停用。模型清單只包含目前登入／設定的 provider（與對話窗的模型選單同源）；若先前指定的 provider 已不可用，會退回跟隨對話視窗的模型。AI 呼叫會消耗模型額度，且可能出錯（逾時、截斷、無法解析整理方案）；筆記優化一律先預覽再套用，整理方案只允許建立資料夾、移動筆記與重新命名，不會刪除。
- TipTap 更新檢查只查 npm registry 的最新版本並提示；TipTap 已打包進 `lib/client.js`，實際更新需要重新建置與發佈外掛。按「立即更新並發版」會依序嘗試本機已登入的 `gh`、GitHub 儲存設定裡的 token（需 Actions: Read and write），都不行時開啟 Actions 頁面；它觸發的是同一個 `.github/workflows/update-editor.yml`（每週排程也用它）。workflow 會更新、重建、跑檢查並開 `chore/update-tiptap-<版本>` PR 到 `dev`，**不會直接發版**；合併 PR 並完成發版後才生效。
- 對齊、文字顏色、上下標等 TipTap 擴充會以 HTML 標籤（`<p style="text-align:…">`、`<span style="color:…">`、`<sub>`／`<sup>`）寫入 Markdown；螢光筆使用 `==文字==`。含合併儲存格的表格以 HTML `<table>` 儲存，欄寬不會寫入 Markdown（重新載入後回復平均分配）。
- 搜尋 L1 需要 `rg`；`node:sqlite` 不可用時只做 L1。FTS 索引是衍生資料，可刪、可重建，不進同步。
- 筆記仍以 Markdown 儲存；TipTap 用 `marked` 解析、編輯後再序列化回 Markdown。原始 HTML、非標準語法或部分巢狀結構可能被正規化或忽略。
- 貼上純文字時會用「看起來像 Markdown」的判斷決定是否解析；若你只想貼上字面文字，可先用 Markdown 原始碼模式貼上再套用。
- 沒有版本歷史或資源回收筒，刪除在確認後立即生效。
- 移動筆記目前用拖曳；列上的操作按鈕可用 Tab 聚焦。

## 儲存位置

- 全域設定：`$DSH_HOME/notebook/settings.json`（0600，非機密）。
- 預設筆記根目錄：`$DSH_HOME/notebook/notes`（可在設定彈窗更改；不存在時儲存後建立）。
- 同步狀態：`<root>/.sync/state.json`（不進目錄樹、不進同步）。
- 索引：`<root>/.index/search.sqlite`（可刪、可重建、不進同步）。
- 機密：`ctx.credentials` → 環境變數 → `$DSH_HOME/notebook/secrets.json`（0600）。
- 目錄樹忽略 dotfiles、`.sync/`、`.index/`、`*.tmp-*`；單檔上限 1 MiB。
- `dsh-learning-tutor` 可把 `notesDir` 指向同一個根目錄。
- Host/Client 通道走已認證的 `/api/notebook` exact fetch route（不是 `/notebook` prefix channel；DSH 0.2.2 的 `connection.rpc.handle` 會因 owner 缺 `webServer` inject 而失敗）。

## 目錄結構

| 路徑 | 說明 |
|---|---|
| `lib/client.js` | 已打包的瀏覽器 bundle（sidebar 入口、資料夾樹、儲存層、TipTap 編輯器）；提交進版控 |
| `src/notebook.js` | bundle 原始碼 |
| `build.mjs` | 以 esbuild 打包；React、react-dom、react/jsx-runtime 保持 external |
| `index.js`、`host/` | Host 半：`/notebook` RPC、檔案層、設定與路徑安全 |
| `cordis.patch.yml` | bundle 列 |
| `locale/*.json` | 外掛管理頁的顯示文字（`en`、`zh`、`zh-TW`） |
| `icon.svg` | 外掛清單圖示 |
| `tools/` | 驗證與發佈腳本，**不會被打包** |
| `BRANCHING.md` | 分支規範（elf-team-rule 第 3 種：自有專案） |
| `.github/workflows/check.yml` | CI：語法、bundle 不變量、註冊契約、打包內容、SVG、tag 對應 |

## 建置

```sh
pnpm install
node build.mjs
node tools/verify-bundle.mjs
node tools/check-host.mjs
node tools/check-sync.mjs
node tools/check-providers.mjs
  node tools/check-search.mjs
  node tools/check-guides.mjs
  node tools/check-client.mjs
  node tools/check-update.mjs
  node tools/check-ui.mjs
  node tools/check-pack.mjs
```

`check-host` 測試 Host 檔案層／設定（含行寬舊值移轉）／路徑安全／RPC／下載到暫存 Downloads；`check-sync` 用記憶體 provider 測試 push／pull／衝突／刪除；`check-providers` 用本機 mock server 測 GitHub／Google／WebDAV／S3；`check-search` 測 FTS／ripgrep；`check-guides` 檢查五份教學的欄位名稱、範例與 `?` 錨點；`check-client` 在 VM 樁環境載入 `lib/client.js`，用假的 `/api/notebook` RPC 驗證遠端 store、首次種子、UI 設定持久化與 `main`／`sidebar.panellist` 註冊，不需要瀏覽器；`check-update` 用假的 `gh`／GitHub API／token 驗證三條觸發路徑、狀態輪詢與 host RPC 防護，不會真的送出 workflow；`check-ui` 用 happy-dom＋真的 React 開啟設定視窗，驗證欄位 `?` 跳到教學列、行寬 auto／自訂切換、更新確認與狀態輪詢。

## 更新 TipTap

所有 `@tiptap/*` 套件共用同一個版本並以精確版本互相 peer-depend，升級時要整組一起換，`lib/client.js` 也要重建並提交。

手動升級：

```sh
node tools/update-editor.mjs --check     # 目前釘的版本 vs npm 最新版
node tools/update-editor.mjs --write     # 把所有 @tiptap/* 釘到最新精確版本
pnpm install
node build.mjs
pnpm run check                           # verify / registration / pack
```

升級後要人工看三件事：

1. **編輯器行為**：WYSIWYG 工具列、表格、待辦清單、連結／圖片插入是否正常。
2. **Markdown round-trip**：開一篇既有筆記、編輯、切到「Markdown 原始碼」確認格式沒有被意外改寫；重要的巢狀結構要另外試。
3. **bundle 大小**：目前約 0.58 MiB；大幅變動時先看 release notes 與實際畫面，再升外掛版本、開 PR。

自動化：`.github/workflows/update-editor.yml` 每週一 UTC 02:00 檢查 npm；有新版時會整組釘版本、重建 bundle、跑檢查，並自動開一個 `chore/update-tiptap-<版本>` PR 到 `dev`（合併前請自行升外掛版本）。也可以在「儲存設定 → 筆記 → 關於」按 **立即更新並發版**（或從 GitHub Actions 頁面手動按 Run workflow）；兩者共用同一個 workflow，只會開 PR，不會直接發版或合併。這個 workflow 需要 repo 的 GitHub Actions 設定允許建立 PR（Settings → Actions → General → Workflow permissions → **Allow GitHub Actions to create and approve pull requests**）；本專案已開啟此設定。

## 分支與發佈

本 repo 依 elf-team-rule **第 3 種（自有專案）** 運作，詳見 [BRANCHING.md](BRANCHING.md)：

- `main`：主庫，只從 `release` 快轉，不在上面提交。
- `dev`：整合分支，只接受開發分支的 PR 合併。
- `release`：唯一的穩定版，只從測過的 `dev` 快轉。
- 開發分支：`feat/*`、`fix/*`、`docs/*`、`chore/*`、`test/*`，從 `dev` 開出。

發佈：

```sh
node tools/release.mjs --dry-run   # 確認會打哪個 tag
node tools/release.mjs             # 驗證後建立 v<package.json version>
git push origin release            # 先 release
git push origin main               # 再 main（快轉）
git push origin v<版本>            # 最後 tag
```

## 授權與致謝

- 本套件以 MIT 授權釋出，詳見 [LICENSE](LICENSE)。
- bundle 內嵌 [TipTap](https://github.com/ueberdosis/tiptap)（MIT）、[ProseMirror](https://prosemirror.net/)（MIT）與 [marked](https://github.com/markedjs/marked)（MIT）；各自的授權聲明適用於對應部分。
