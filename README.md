# 筆記本（DeepSeek Harness 外掛）

[![check](https://github.com/TW199501/dsh-notebook/actions/workflows/check.yml/badge.svg)](https://github.com/TW199501/dsh-notebook/actions/workflows/check.yml)

在 DeepSeek Harness 左側欄加入 **筆記本** 入口：用資料夾整理 Markdown 筆記，並以 [`md-editor-rt`](https://github.com/imzbf/md-editor-rt)（`md-editor-v3` 的 React 版）編輯——CodeMirror 6 原始碼、格式工具列（含上下標、全螢幕、HTML 預覽）、即時分割預覽、純預覽、標題目錄、復原／重做與快捷鍵。編輯器介面也有自訂的繁體中文（zh-TW）語言包。

- 版本 `1.2.0`（可收合／調整寬度的目錄、編輯器 zh-TW 語言包、擴充工具列）。
- 以 DeepSeek Harness `0.2.2-rc.5` 的 Web 用戶端模組表建置（頁面提供 React 18.3.1 與 react-dom）；bundle 已預先打包並提交，安裝時**不需要**建置、不安裝執行期相依、也沒有安裝腳本。
- 筆記與資料夾存在本機應用程式的瀏覽器儲存空間（`dsh.notebook.v1`），不寫入工作階段或檔案。

## 功能

- **資料夾樹**：新增資料夾／子資料夾、重新命名、刪除（含內容確認）、展開收合、搜尋；目錄欄可一鍵收成窄條，讓編輯區變寬，也能拖曳右側分隔線調整寬度（雙擊分隔線回到預設 272px）。收合狀態與寬度會記住。
- **Markdown 筆記**：新增、重新命名、刪除；把筆記拖到資料夾（或根層）即移動。
- **md-editor-rt 編輯器**：粗體、底線、斜體、刪除線、上下標、標題、引用、無序／有序／待辦清單、行內程式碼、程式碼區塊、連結、圖片網址、表格、復原／重做、儲存、即時預覽、純預覽、HTML 預覽、標題目錄、瀏覽器全螢幕與編輯器全螢幕。
- **自動儲存**：停止輸入後寫入，頁尾顯示「儲存中…／已儲存 HH:MM」、字元數與行數；工具列的儲存鍵與 `⌘S`／`Ctrl+S` 可立即寫入。
- **匯出**：複製整篇 Markdown、下載 `.md`。
- **介面語言**：英文、簡體中文、繁體中文（外掛管理頁與側欄標籤）；編輯器工具列另有自訂的 zh-TW 語言包（覆蓋在 md-editor 內建的 zh-CN 字典上，新版本新增的詞條會先回退簡中）。
- **主題**：跟隨 DSH 的淺色／深色主題，並以 `--dsw-alias-*` token 覆蓋編輯器配色。
- 全螢幕使用打包進 bundle 的 `screenfull`，不需要 CDN。Mermaid、KaTeX、ECharts、Prettier 與圖片上傳仍關閉（它們需要額外載入 CDN 資源或上傳後端）；程式碼區塊若載不到 highlight.js 會以純文字顯示。

## 安裝

### 方式 A：從 GitHub 安裝（推薦）

- **圖形介面**：外掛頁（側邊欄 Plugins）→ **新增外掛** → 在「包名或地址」貼上
  `https://github.com/TW199501/dsh-notebook`
- **命令列**：

  ```sh
  dsh plugin --profile desktop add github:TW199501/dsh-notebook#v1.2.0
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
pnpm pack            # 產生 dsh-notebook-1.2.0.tgz（內容由 package.json 的 files 決定）
dsh plugin --profile desktop add ./dsh-notebook-1.2.0.tgz
```

## 使用

1. 從左側欄點 **筆記本**（計算機圖示之後）。
2. 左欄是資料夾樹：**+** 新增筆記、資料夾圖示新增資料夾；兩者都建立在你目前選取的資料夾，或最上層。目錄標題右側的面板圖示可把目錄收成窄條，再按左側窄條的圖示展開；拖曳目錄右緣可調整寬度。
3. 新筆記會選取標題，輸入標題後按 Enter 進入編輯器。
4. 工具列提供格式化、上下標、插入表格／連結／圖片網址、復原、儲存、預覽切換、HTML 預覽、標題目錄與全螢幕；原始碼區支援 Markdown 語法高亮與自動換行，預覽即時更新。
5. 停止輸入後自動儲存；頁尾顯示狀態與字數。`⌘S`／`Ctrl+S` 可立即寫入。
6. 滑過列可看到操作：資料夾有新增筆記／重新命名／刪除，筆記有刪除；刪除前會確認。
7. 搜尋欄搜尋標題與內文，結果顯示資料夾路徑；在搜尋欄按 Escape 清除。
8. 標題右側可複製 Markdown、下載 `.md`、刪除筆記。

## 更新與移除

```sh
dsh plugin --profile desktop remove dsh-notebook
dsh plugin --profile desktop add github:TW199501/dsh-notebook#v<新版本>
```

移除後側欄入口消失，但已儲存的筆記仍在瀏覽器儲存空間中，重新安裝即可看到。

## 限制

- 筆記存在本機瀏覽器儲存空間（`dsh.notebook.v1`），不寫入工作階段、檔案或任何伺服器，也不跨裝置同步；儲存空間滿時頁尾顯示「未儲存：儲存空間已滿」。
- 換 origin（例如改用不同 port 的 `dsh web`）會被視為另一個儲存空間；桌面版使用固定的 `dsh-app://app` origin。
- Markdown 由 md-editor-rt 以 markdown-it 渲染並經 `xss` 過濾；原始 HTML 會被過濾而非執行。
- 沒有版本歷史或資源回收筒，刪除在確認後立即生效。
- 移動筆記目前用拖曳；列上的操作按鈕可用 Tab 聚焦。

## 目錄結構

| 路徑 | 說明 |
|---|---|
| `lib/client.js` | 已打包的瀏覽器 bundle（sidebar 入口、資料夾樹、儲存層、md-editor-rt 編輯器）；提交進版控 |
| `src/notebook.js` | bundle 原始碼 |
| `build.mjs` | 以 esbuild 打包；React、react-dom、react/jsx-runtime 保持 external |
| `index.js`、`cordis.patch.yml` | Host 半與 bundle 列；Host 半不做事 |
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
node tools/check-client.mjs
node tools/check-pack.mjs
```

`check-client` 會在 VM 樁環境載入 `lib/client.js`、呼叫 `apply(ctx)`，驗證服務注入、`main`／`sidebar.panellist` 註冊、md-editor CSS 注入與首次種子，不需要瀏覽器。

## 更新 md-editor-rt

`md-editor-rt` 版本以**精確版本**釘在 `package.json`，`lib/client.js` 是提交進版控的建置產物，所以升級時要重新打包並一起提交。

手動升級：

```sh
node tools/update-editor.mjs --check     # 目前釘的版本 vs npm 最新版
node tools/update-editor.mjs --write     # 把 package.json 改成最新精確版本
pnpm install
node build.mjs
pnpm run check                           # verify / registration / pack
```

升級後要人工看三件事：

1. **工具列**：比對新版 `allToolbar` 與 `src/notebook.js` 的 `EDITOR_TOOLBARS`，把可用的新項目加進去；需要 CDN（Mermaid、KaTeX、Prettier、ECharts）的仍維持關閉。
2. **zh-TW 語言包**：我們的字典是「覆蓋在 `zh_CN` 上」的，所以新版新增的詞條不會消失，但會先顯示簡中；重要的新字串要補到 `src/notebook.js` 的 `editorZhTW`。
3. **bundle 大小與行為**：`lib/client.js` 目前約 2.0 MiB；大幅變動時先看 release notes 與實際畫面，再升外掛版本、開 PR。

自動化：`.github/workflows/update-editor.yml` 每週一 UTC 02:00 檢查 npm；有新版時會釘版本、重建 bundle、跑檢查，並自動開一個 `chore/update-md-editor-rt-<版本>` PR 到 `dev`（合併前請自行升外掛版本）。也可以從 Actions 手動觸發。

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
- bundle 內嵌 [md-editor-rt](https://github.com/imzbf/md-editor-rt)（MIT）、[CodeMirror 6](https://codemirror.net/)（MIT）、[markdown-it](https://github.com/markdown-it/markdown-it)（MIT）與 [xss](https://github.com/leizongmin/js-xss)（MIT）；各自的授權聲明適用於對應部分。
