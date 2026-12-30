# 開發工具

這裡的腳本只在本機與 CI 使用，**不會被打包**給外掛使用者。

| 指令 | 用途 |
|---|---|
| `node build.mjs`（repo 根目錄） | 用 esbuild 把 `src/notebook.js` 與 TipTap／ProseMirror 打包成 `lib/client.js`（React、react-dom 保持 external，由頁面模組表提供） |
| `node tools/verify-bundle.mjs` | 檢查 manifest、patch、三語 locale、icon、bundle 註冊與外部相依 |
| `node tools/check-host.mjs` | 用 Node 內建模組測試 Host 檔案層、設定、路徑安全、衝突與 RPC dispatch（暫存目錄） |
| `node tools/check-sync.mjs` | 用記憶體 provider 測試同步核心：push／pull、衝突副本、刪除、state 權限 |
| `node tools/check-providers.mjs` | 用本機 mock server 測試 GitHub／Google Drive／WebDAV／S3 的協定呼叫 |
| `node tools/check-search.mjs` | 測試 SQLite FTS 建立／增量／損壞退回、CJK 與 ripgrep |
| `node tools/check-guides.mjs` | 檢查 zh-TW 設定說明的五種儲存方式、實際欄位名稱、範例與 `?` 錨點 |
| `node tools/check-client.mjs` | 在 VM 樁環境實際載入 `lib/client.js` 並呼叫 `apply(ctx)`，用假的 `/notebook` RPC 驗證遠端 store、首次種子、UI 設定持久化與兩個 slot |
| `node tools/check-update.mjs` | 用 fake `gh`／GitHub API／token 測試 TipTap 更新工作流的三條觸發路徑、狀態輪詢與 host RPC 防護（不會實際觸發） |
| `node tools/check-ui.mjs` | 用 happy-dom＋真的 React 渲染 `lib/client.js` 的設定視窗：欄位 `?` 跳教學、行寬 auto／自訂切換、TipTap 更新確認與狀態輪詢 |
| `node tools/check-clipboard.mjs` | 用 happy-dom＋真 TipTap 測試表格右鍵剪貼簿：快捷鍵文案、無選取停用、單格文字 copy/paste、多格 table→table、TSV 純文字、多格剪下不刪列欄、純文字貼上與空／被拒剪貼簿 |
| `node tools/check-code-block-copy.mjs` | 用 happy-dom＋真 TipTap 測試程式碼區塊複製按鈕：NodeView、aria-label、只複製純文字、勾勾狀態與計時恢復、`execCommand` fallback、失敗提示 |
| `node tools/check-mermaid.mjs` | 用 happy-dom＋假 renderer 測試 Mermaid code block：只對 mermaid 語言觸發、SVG 插入、錯誤狀態、編輯後 400ms debounce 重繪、語言切換 |
| `node tools/check-mermaid-paste.mjs` | 測試 Mermaid 貼上偵測：裸 Mermaid、無語言／已標 mermaid 的 fence、非 Mermaid 與散文不誤判、front matter／CRLF |
| `node tools/check-pack.mjs` | 用 `npm pack --dry-run` 檢查打包內容正好是執行期檔案，工具與 lockfile 不會混入 |
| `node tools/release.mjs --dry-run` / `--check` | 版本與 tag 對應；`--check` 供 CI 在 tag push 時使用 |
| `node tools/update-editor.mjs [--check\|--write]` | 比對並釘住最新的 `@tiptap/*` 版本；`--write` 只改 `package.json`，重建與檢查由人或 `update-editor` workflow 執行 |

完整流程：

```sh
pnpm install          # 只裝建置用的 devDependencies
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
node tools/check-editor.mjs
node tools/check-paste.mjs
node tools/check-clipboard.mjs
node tools/check-code-block-copy.mjs
node tools/check-mermaid.mjs
node tools/check-mermaid-paste.mjs
node tools/check-pack.mjs
```

`lib/client.js` 要一起提交，使用者從 GitHub 安裝時不需要任何建置步驟。
