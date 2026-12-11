# 開發工具

這裡的腳本只在本機與 CI 使用，**不會被打包**給外掛使用者。

| 指令 | 用途 |
|---|---|
| `node build.mjs`（repo 根目錄） | 用 esbuild 把 `src/notebook.js` 與 `md-editor-rt` 打包成 `lib/client.js`（React、react-dom 保持 external，由頁面模組表提供） |
| `node tools/verify-bundle.mjs` | 檢查 manifest、patch、三語 locale、icon、bundle 註冊與外部相依 |
| `node tools/check-client.mjs` | 在 VM 樁環境實際載入 `lib/client.js` 並呼叫 `apply(ctx)`，驗證服務注入、兩個 slot、md-editor CSS 注入與首次種子 |
| `node tools/check-pack.mjs` | 用 `npm pack --dry-run` 檢查打包內容正好是執行期檔案，工具與 lockfile 不會混入 |
| `node tools/release.mjs --dry-run` / `--check` | 版本與 tag 對應；`--check` 供 CI 在 tag push 時使用 |
| `node tools/update-editor.mjs [--check\|--write]` | 比對並釘住最新的 `md-editor-rt`；`--write` 只改 `package.json`，重建與檢查由人或 `update-editor` workflow 執行 |

完整流程：

```sh
pnpm install          # 只裝建置用的 devDependencies
node build.mjs
node tools/verify-bundle.mjs
node tools/check-client.mjs
node tools/check-pack.mjs
```

`lib/client.js` 要一起提交，使用者從 GitHub 安裝時不需要任何建置步驟。
