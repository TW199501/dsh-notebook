/**
 * Detailed zh-TW setup guides for Settings → Setup guide.
 *
 * Field names below must match the labels rendered in the settings tabs.
 * Each field `id` is also the anchor used by the small "?" button next to
 * that field, so clicking it jumps straight to the matching table row.
 */
export const SETTINGS_GUIDES_ZH_TW = {
  local: {
    fit: '只想在這台電腦用筆記本，或想自己挑一個好找的資料夾（例如 ~/Documents/Notes）→ 選「本地」。',
    prepare: [
      '一個你記得住、而且目前帳號有寫入權限的資料夾位置；資料夾還不存在也沒關係，儲存時會自動建立。',
      '如果想讓 dsh-learning-tutor 的筆記放在同一處：只要 dsh-notebook 已安裝、啟用，小老師會自動沿用 Notebook 目前的根目錄，不需要另外設定。',
    ],
    steps: [
      { title: '開啟設定', text: '在筆記本左上角按齒輪 → 進入「儲存設定」→ 選「本地」分頁。' },
      {
        title: '填寫「筆記本資料夾」',
        text: 'macOS 可填 `~/Documents/Notes`，Windows 可填 `D:\\Notes`。`~` 代表目前使用者的家目錄：macOS 是 `/Users/你的帳號`，Windows 是 `C:\\Users\\你的帳號`。也可以按「瀏覽…」挑選。',
      },
      {
        title: '決定要不要勾「建立 dsh-notebook 子資料夾」',
        text: '不勾：筆記直接放在上面填的資料夾。勾選：會在那個資料夾裡再建一層 `dsh-notebook`，避免和其他檔案混在一起；例如填 `~/Documents/Notes` 會變成 `~/Documents/Notes/dsh-notebook`。',
      },
      { title: '按「驗證資料夾」', text: '會顯示「資料夾可用。」或「資料夾尚不存在，儲存時會建立。」；若是紅色訊息，先依下方常見錯誤修正。' },
      { title: '按「儲存並套用」', text: '設定視窗關閉後，新的根目錄就生效。若資料夾原本不存在，會在這一步建立。' },
      { title: '（可選）搜尋與索引', text: '同一頁的「搜尋」可選「自動」「ripgrep」「SQLite FTS 索引」或「關閉」。不確定就保持「自動」：2,000 篇以下用 ripgrep，超過才用 SQLite FTS；大量匯入或搜尋結果看起來過期，可按「重建索引」。' },
      { title: '讓 dsh-learning-tutor 一起使用', text: '保持 dsh-notebook 啟用即可。小老師每次執行時會先問 Notebook 目前的根目錄；只有在沒有 Notebook 時才會退回它的 `notesDir`，再退回目前工作區。' },
    ],
    fields: [
      { id: 'local-dir', name: '筆記本資料夾', example: '~/Documents/Notes（macOS）／D:\\Notes（Windows）', note: '可填絕對路徑或以 ~/ 開頭的家目錄路徑。不存在的資料夾會在「儲存並套用」時建立；目前帳號必須有寫入權限。' },
      { id: 'local-subfolder', name: '建立 dsh-notebook 子資料夾', example: '勾選：~/Documents/Notes/dsh-notebook', note: '若想直接使用「筆記本資料夾」那層，就不要勾。路徑若已以 dsh-notebook 結尾，不會再重複加一層。' },
      { id: 'local-search', name: '搜尋', example: '自動', note: '自動模式：2,000 篇以下用 ripgrep，超過時改用 SQLite FTS。搜尋功能不確定時選「自動」就好。' },
    ],
    errors: [
      { symptom: '「資料夾不可用。」或按驗證失敗', cause: '路徑打錯、沒有權限，或那其實是一個檔案。', fix: '用「瀏覽…」重新挑一個資料夾，或先建立家目錄下的子資料夾（例如 `mkdir -p ~/Documents/Notes`）再填路徑。Windows 請填 `D:\\Notes` 這種絕對路徑，不要用 `/` 結尾。' },
      { symptom: '顯示「資料夾尚不存在，儲存時會建立。」', cause: '這不是錯誤，只是提醒。', fix: '按「儲存並套用」即可，外掛會自動建立資料夾。' },
      { symptom: 'dsh-learning-tutor 存到別的資料夾', cause: '小老師沒偵測到已啟用的 dsh-notebook，或它的 notesDir 指向別處。', fix: '先確認 dsh-notebook 已啟用並重新開啟筆記本設定；只要 Notebook 啟用，小老師會優先使用它的根目錄。若你同時停用了 Notebook，才需要在 dsh-learning-tutor 的設定把 `notesDir` 指向同一個資料夾。' },
      { symptom: '剛匯入或剛改過大量筆記，搜尋結果還是舊的', cause: 'SQLite FTS 索引尚未重建。', fix: '到「本地」分頁最下方按「重建索引」，完成後再搜尋一次。' },
    ],
  },

  github: {
    fit: '想在多台電腦同步、又不想自架伺服器；你已經有 GitHub 帳號 → 選「GitHub」。建議用一個獨立的私人倉庫。',
    prepare: [
      '一個 GitHub 帳號。',
      '一個 **Private（私人）** 倉庫，例如 `my-notes`，而且要有一個名為 `main` 的分支（最簡單是在 GitHub 建立 repo 時勾「Add a README file」）。',
      '一組 Fine-grained personal access token，權限是這個 repo 的 Contents: Read and write。若想從「關於」按鈕直接觸發 TipTap 更新工作流，另外勾 Actions: Read and write。',
    ],
    steps: [
      { title: '建立私人倉庫', text: '到 github.com 右上角「+」→ New repository → Repository name 填 `my-notes` → 選 **Private** → 勾「Add a README file」→ Create repository。這樣 `main` 分支會存在。若你已經有現成 repo，直接用即可。' },
      { title: '建立 Fine-grained token', text: '點右上角頭像 → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。Token name 填 `dsh-notebook`；Expiration 選你方便的期限；Resource owner 選自己的帳號；Repository access 選 Only select repositories → 只勾 `my-notes`。' },
      { title: '設定最小權限', text: '在 Repository permissions 找到 Contents → 改成 **Read and write**（Metadata 會自動是 Read-only）。若要使用「立即更新並發版」按鈕，再找 Actions → Read and write。按 Generate token，立即複製 `github_pat_...`（離開頁面後看不到）。' },
      { title: '回到筆記本填寫欄位', text: '開啟「儲存設定」→ GitHub：擁有者填 `your-name`；倉庫只填 repo 名稱 `my-notes`（不是 `your-name/my-notes`）；分支填 `main`；路徑前綴填 `notes/`（想放在 repo 根目錄就留空）。把剛才複製的 token 貼到「Personal access token」；「允許公開倉庫」先保持不勾。' },
      { title: '啟用並儲存', text: '把分頁最上方的「啟用此同步」開關打開 → 按最下方「儲存並套用」。' },
      { title: '測試與第一次同步', text: '重新打開「儲存設定 → GitHub」→ 按「測試連線」（它只測已儲存的設定）。成功後，到「本地」分頁按「立即同步」。之後存檔會自動同步。' },
    ],
    fields: [
      { id: 'github-owner', name: '擁有者', example: 'your-name', note: '你的 GitHub 使用者名稱或組織名稱。' },
      { id: 'github-repo', name: '倉庫', example: 'my-notes', note: '只填 repo 名稱，不要填整個網址，也不要填 `your-name/my-notes`。' },
      { id: 'github-branch', name: '分支', example: 'main', note: '必須是已經存在的分支；新 repo 通常叫 main。' },
      { id: 'github-path', name: '路徑前綴', example: 'notes/', note: '筆記在 repo 內要放的資料夾。留空＝使用 repo 根目錄。' },
      { id: 'github-token', name: 'Personal access token', example: 'github_pat_xxxxxxxx', note: 'Fine-grained token；至少給這個 repo 的 Contents: Read and write。只在儲存時寫入機密儲存區，不會寫進 settings.json。' },
      { id: 'github-allow-public', name: '允許公開倉庫', example: '不勾', note: '預設會拒絕公開倉庫。只有在你接受「任何人可閱讀 repo 的所有筆記」時才勾。' },
      { id: 'github-enable', name: '啟用此同步', example: '打開開關', note: '同一時間只能啟用一種同步。切換後要按「儲存並套用」才算完成；原本的 provider 會被關閉。' },
    ],
    errors: [
      { symptom: '401 Bad credentials', cause: 'Token 貼錯、已過期或已撤銷。', fix: '回到 GitHub 重新產生 token，貼上新的值再儲存。' },
      { symptom: '403 Resource not accessible by personal access token', cause: 'Token 沒有這個 repo 的 Contents 權限，或所選 repo 不對。', fix: '編輯 token 的 Repository access 與 Contents（Read and write）；要觸發更新工作流則另加 Actions（Read and write）。' },
      { symptom: '「Repository is public; enable "allow public" or use a private repository.」', cause: '你填的是公開 repo，但沒有勾「允許公開倉庫」。', fix: '把 repo 改成 Private（Settings → General → Danger Zone → Change visibility）；若你確實想公開，再勾「允許公開倉庫」。' },
      { symptom: '「Token can read this repository but has no push permission.」', cause: 'Token 只有讀取權限。', fix: '把該 repo 的 Contents 改成 Read and write 後重新儲存 token。' },
      { symptom: '「GitHub branch ... has no commit」', cause: 'Repo 還沒有初始 commit，或你填錯了分支。', fix: '在 GitHub 用 Add a README file 建立初始 commit，或把分支改成實際存在的名稱（例如 main）。' },
      { symptom: '「測試連線」還在用舊設定', cause: '測試只會讀已儲存的設定，不會用表單上尚未儲存的值。', fix: '先按「儲存並套用」，重新開啟設定，再按「測試連線」。' },
      { symptom: '同一篇同時改了本地與雲端', cause: '同步時版本不一致。', fix: '本地版本會保留，遠端版本會另存一份 `.conflict-<UTC>.md`；到本地目錄打開衝突檔手動合併，再同步一次。' },
    ],
  },

  google: {
    fit: '你已經有 Google 帳號、想用 Google Drive 同步，又不想自架伺服器 → 選「Google 雲盤」。第一次需要自己到 Google Cloud Console 建立 OAuth 用戶端。',
    prepare: [
      'Google 帳號，以及能打開 Google Cloud Console 的瀏覽器。',
      '在 Google Cloud 建立一個專案、啟用 Google Drive API，並建立 OAuth 用戶端（步驟如下）。',
      '一個 OAuth Playground 產生的 refresh token；外掛只會用到 `drive.file` scope，也就是只能存取外掛自己建立／授權的檔案，以及你提供給它的資料夾。',
    ],
    steps: [
      { title: '建立 Google Cloud 專案', text: '打開 https://console.cloud.google.com/ → 最上方專案選單 → New Project → 名稱填 `dsh-notebook` → Create → 建立後切換到這個專案。' },
      { title: '啟用 Google Drive API', text: '左側選單 APIs & Services → Library → 搜尋「Google Drive API」→ 點進後按 Enable。' },
      { title: '設定 OAuth 同意畫面', text: 'APIs & Services → OAuth consent screen → 使用者類型選 External（Google Workspace 內部使用可選 Internal）→ App name 填 `dsh-notebook`，填必填的支援信箱 → Save and continue。Scopes 不用額外手動加（外掛使用 `https://www.googleapis.com/auth/drive.file`）。Testing 狀態下到 Test users 把自己 Google 帳號加入。' },
      { title: '建立 OAuth 用戶端', text: 'APIs & Services → Credentials → Create credentials → OAuth client ID → Application type 選 **Web application** → Name 填 `dsh-notebook` → Authorized redirect URIs 按 Add URI，貼上 `https://developers.google.com/oauthplayground` → Create。記下 Client ID 與 Client secret。' },
      { title: '用 OAuth Playground 取得 Refresh token', text: '打開 https://developers.google.com/oauthplayground/ → 右上齒輪 → 勾 Use your own OAuth credentials → 貼上 Client ID、Client secret → 關掉設定 → Step 1 的 scope 欄位貼 `https://www.googleapis.com/auth/drive.file` → Authorize APIs → 用要同步的 Google 帳號登入並同意 → 回到 Step 2 按 Exchange authorization code for tokens → 複製 **Refresh token**（通常是 `1//` 開頭）。' },
      { title: '回到筆記本填寫欄位', text: '「儲存設定 → Google 雲盤」：OAuth 用戶端 ID = Client ID；OAuth 用戶端密鑰 = Client secret；Refresh token = 上一步複製的值；資料夾 ID（選填）建議先留空，外掛會自動在「我的雲端硬碟」建立名為 `dsh-notebook` 的資料夾。' },
      { title: '啟用、儲存、測試', text: '把「啟用此同步」開關打開 → 按「儲存並套用」→ 重新打開設定 → 按「測試連線」。成功後到「本地」分頁按「立即同步」。' },
      { title: '避免 refresh token 七天後失效', text: '在 OAuth consent screen 的 Publishing status 按 Publish app（個人使用可只停在「Testing」以外狀態）。若維持 Testing，Google 的 refresh token 七天後會失效；驗證時會出現 `invalid_grant`。屆時重新到 OAuth Playground 做一次 Step 1–2 換新的 refresh token，貼回欄位、儲存即可。' },
    ],
    fields: [
      { id: 'google-client-id', name: 'OAuth 用戶端 ID', example: '1234567890-xxxxxxxx.apps.googleusercontent.com', note: '你建立的 OAuth client ID；可在 Credentials 頁複製。' },
      { id: 'google-client-secret', name: 'OAuth 用戶端密鑰', example: 'GOCSPX-xxxxxxxx', note: '同一個 OAuth client 的 Client secret；存到機密儲存區，不會寫進 settings.json。' },
      { id: 'google-refresh-token', name: 'Refresh token', example: '1//0gXxxxxxxxx', note: '由 OAuth Playground 的 Step 2 取得。Testing 狀態的 token 可能七天後失效；可以重新授權取得新的。' },
      { id: 'google-folder-id', name: '資料夾 ID（選填）', example: '留空優先（或 1AbCdEfGh...）', note: '留空＝自動建立 dsh-notebook 資料夾。若填現有資料夾網址 `https://drive.google.com/drive/folders/<這一段>` 的 ID；但 `drive.file` 看不到你在 Drive 手動建立的資料夾，建議先留空。' },
      { id: 'google-enable', name: '啟用此同步', example: '打開開關', note: '一次只能啟用一種同步；改完要「儲存並套用」，再用「測試連線」確認。' },
    ],
    errors: [
      { symptom: '「Google Drive OAuth client ID, client secret and refresh token are required」', cause: '三個必要欄位有一個以上是空的。', fix: '把 Client ID、Client secret、Refresh token 三個都填好再儲存；它們來自同一個 Google Cloud 專案／OAuth client。' },
      { symptom: '`invalid_grant`、Token 一直過期', cause: 'Refresh token 已失效或過期（Testing 模式七天、使用者改密碼或撤銷權限也會失效）。', fix: '重新到 OAuth Playground 用同一個 scope 產生新的 refresh token，貼上新值。想避免七天到期，請把 OAuth consent screen 發佈（Publish app）。' },
      { symptom: '`redirect_uri_mismatch`', cause: 'OAuth client 的 Authorized redirect URI 沒有填對。', fix: 'Credentials → 你的 OAuth client → Authorized redirect URIs 必須完全等於 `https://developers.google.com/oauthplayground`（不要多斜線或空格）。' },
      { symptom: '403 或「Google Drive token refresh failed」', cause: 'Drive API 沒啟用、drive.file scope 不符，或資料夾 ID 指向外掛看不到的資料夾。', fix: '確認 Google Drive API 已 Enable、使用 `https://www.googleapis.com/auth/drive.file`、先把「資料夾 ID（選填）」清空再試。' },
      { symptom: '登入 Google 時說應用程式尚未驗證／無法使用', cause: 'OAuth 同意畫面還在 Testing，且你的帳號不在 Test users。', fix: 'OAuth consent screen → Test users 加入你自己的 Google 帳號；或把應用程式發佈。個人自用不需要送 Google 應用驗證。' },
    ],
  },

  webdav: {
    fit: '你已經有 Nextcloud、Synology NAS 或堅果雲，想自己掌控檔案 → 選「WebDAV」。只要對方提供 WebDAV URL 與帳號密碼即可。',
    prepare: [
      '已開啟 WebDAV 服務的雲端或 NAS，以及它的 WebDAV 網址。',
      '一組 WebDAV 使用者名稱與密碼；有兩步驟驗證的服務通常要用「應用程式密碼」，不是登入密碼。',
      '一個想放筆記的資料夾／路徑（可不存在，測試連線時會嘗試用 MKCOL 建立）。',
    ],
    steps: [
      { title: '準備 WebDAV URL 與帳號', text: 'Nextcloud 通常已內建 WebDAV；Synology 要到套件中心安裝 WebDAV Server 並啟用 HTTPS（預設 5006，HTTP 是 5005）；堅果雲的 WebDAV 伺服器是 `https://dav.jianguoyun.com/dav/`。' },
      { title: '建立應用程式密碼', text: 'Nextcloud：右上頭像 → Settings → Security → App passwords → 新增一個給 dsh-notebook 的密碼。堅果雲：帳號設定 → 安全 → 應用密碼 → 新增。Synology 若沒開兩步驟驗證，使用 DSM 帳號密碼；有開的話請用對應的應用程式密碼。' },
      { title: '填寫「伺服器 URL」', text: '填到你想同步的 WebDAV 資料夾。Nextcloud 範例：`https://cloud.example.com/remote.php/dav/files/使用者名稱/Notes/`；Synology 範例：`https://nas.example.com:5006/Notes/`；堅果雲：`https://dav.jianguoyun.com/dav/`。' },
      { title: '決定「遠端路徑」', text: '這是在上面 URL 之下、用來放筆記的子資料夾。想直接用 URL 所指的資料夾 → 留空。想再多一層 → 填 `notebook`（例如堅果雲的 URL 加 `notebook` 會變成 `/dav/notebook/`）。Nextcloud URL 已包含 `Notes/` 時就不要再填一次 `Notes`。' },
      { title: '驗證、儲存、測試', text: '按「測試連線」會在已儲存設定上檢查；如果是第一次，先填好欄位 → 打開「啟用此同步」→ 按「儲存並套用」→ 重新開啟設定 → 再按「測試連線」。成功後到「本地」分頁按「立即同步」。' },
      { title: '後面新增的資料夾', text: '同步時會自動建立缺少的子資料夾（使用 WebDAV MKCOL）。如果伺服器不允許 MKCOL，會出現在錯誤訊息裡，請改用手動建立或換有權限的帳號。' },
    ],
    fields: [
      { id: 'webdav-url', name: '伺服器 URL', example: 'https://cloud.example.com/remote.php/dav/files/your-name/Notes/', note: '要包含完整 https://，可包含路徑（Nextcloud 的 /remote.php/dav/files/帳號/… 是必要的）。自簽憑證可能被拒絕，請使用有效 HTTPS 憑證。' },
      { id: 'webdav-username', name: '使用者名稱', example: 'your-name', note: 'Nextcloud／Synology 的登入帳號，或堅果雲的註冊信箱。' },
      { id: 'webdav-password', name: 'WebDAV 密碼', example: '應用程式密碼（不是登入密碼）', note: '存到機密儲存區。若你開了 2FA，請用 App password／應用密碼。' },
      { id: 'webdav-path', name: '遠端路徑', example: '留空，或 notebook', note: '相對於「伺服器 URL」的子資料夾。Nextcloud URL 已指向 Notes/ 時請留空；想放在它下面一層就填 notebook。' },
      { id: 'webdav-enable', name: '啟用此同步', example: '打開開關', note: '一次只能開一種同步；要「儲存並套用」後才會生效。' },
    ],
    errors: [
      { symptom: 'WebDAV HTTP 401 或 403', cause: '帳號密碼不符、用了登入密碼而不是應用程式密碼，或伺服器沒開 WebDAV。', fix: '重新產生應用程式密碼；確認服務已啟用。Synology 也要確認該共用資料夾的權限有包含你的帳號。' },
      { symptom: '404 / `WebDAV entry not found` / MKCOL failed', cause: 'URL 路徑拼錯、帳號在 DAV URL 中打錯，或沒有建立資料夾的權限。', fix: '先確認 `https://.../remote.php/dav/files/你的帳號/` 可以在瀏覽器／其他 WebDAV 用戶端打開，再把「遠端路徑」改成可寫入的資料夾或留空。' },
      { symptom: '檔案出現在 .../Notes/notebook/ 而不是 .../Notes/', cause: 'URL 已經包含 Notes/，但「遠端路徑」又填了 notebook。', fix: '把「遠端路徑」清空；或把 URL 改成上一層再把 path 填 Notebook。' },
      { symptom: 'TLS／憑證錯誤或 network error', cause: 'URL 是自簽憑證或過期憑證，Node 的 fetch 預設會拒絕。', fix: '在伺服器換上受信任的 HTTPS 憑證；區域網路暫時測試可先用 http（但資料未加密，僅限可信任內網）。' },
      { symptom: '按「測試連線」失敗但欄位列都對', cause: '測試只讀已儲存的設定，或帳號密碼剛改卻還沒按儲存。', fix: '按「儲存並套用」，關掉設定再重開，再按一次「測試連線」。' },
    ],
  },

  s3: {
    fit: '你有 AWS S3、Cloudflare R2、MinIO 或其他 S3 相容的 bucket → 選「S3」。適合想自己控制 bucket、權限與費用的使用者。',
    prepare: [
      '一個已經建立好的 bucket（外掛不會幫你建立 bucket）。',
      '一組 Access key ID / Secret access key；最好建立專用帳號並只給這個 bucket 與 prefix 的最小權限。',
      'Endpoint 與 Region（各家不同，見下方欄位範例）。',
    ],
    steps: [
      { title: '建立 bucket', text: 'AWS S3：S3 console → Create bucket；Cloudflare R2：Dashboard → R2 Object Storage → Create bucket；MinIO：Console → Buckets → Create Bucket。建議保持 bucket 非公開，並開啟 Block Public Access（若有）。' },
      { title: 'AWS 最小權限', text: '建立一個只給這個 bucket 的 IAM 使用者／角色與 access key。至少需要：對 bucket 的 ListBucket，以及對 `notebook/*` 的 GetObject、PutObject、DeleteObject。不要開多餘的 bucket 或別的前綴權限。' },
      { title: 'Cloudflare R2 權限', text: '在 R2 建立一組 S3 API Token：權限選 Object Read & Write，限定這個 bucket。Endpoint 用 `https://<account_id>.r2.cloudflarestorage.com`，Region 必須填 `auto`。' },
      { title: 'MinIO 權限', text: '用 Access Key 對應的 policy 給這 bucket 的 List/Get/Put/Delete 權限。Endpoint 填 MinIO 的 URL（例如 `http://192.168.1.10:9000`）；Region 一般填 `us-east-1`，若你的 MinIO 設定不同就跟著改。' },
      { title: '填寫欄位', text: 'Endpoint 於 AWS 可用 `https://s3.ap-northeast-1.amazonaws.com`；Region 填對應的 `ap-northeast-1`；Bucket 填 bucket 名稱；前綴填 `notebook`；再填 Access key ID 與 Secret access key。' },
      { title: '啟用、儲存、測試', text: '打開「啟用此同步」→ 按「儲存並套用」→ 重新開啟設定 → 按「測試連線」。測試成功後到「本地」分頁按「立即同步」。外掛使用 path-style URL（`Endpoint/bucket/…`）與 SigV4。' },
    ],
    fields: [
      { id: 's3-endpoint', name: 'Endpoint', example: 'https://s3.ap-northeast-1.amazonaws.com', note: 'AWS：對應 region 的 endpoint；Cloudflare R2：`https://<account_id>.r2.cloudflarestorage.com`；MinIO：你的伺服器 URL。結尾不要加斜線，也不要加 bucket 名稱。' },
      { id: 's3-region', name: 'Region', example: 'ap-northeast-1（AWS）／auto（R2）／us-east-1（MinIO 預設）', note: '要與端點／簽章一致；R2 固定填 auto。錯誤的 Region 通常會得到 SignatureDoesNotMatch。' },
      { id: 's3-bucket', name: 'Bucket', example: 'my-notebook-bucket', note: '已存在 bucket 的名稱；不要把 endpoint 或完整網址填在這裡。' },
      { id: 's3-prefix', name: '前綴', example: 'notebook', note: 'bucket 內的物件路徑前綴；不用自己建立資料夾，外掛寫入時會用這個前綴。也能留空使用 bucket 根目錄。' },
      { id: 's3-access-key-id', name: 'Access key ID', example: 'AKIAXXXXXXXXXXXXXXXX', note: 'IAM 或 R2／MinIO 建立的那組 Access key ID。' },
      { id: 's3-secret-access-key', name: 'Secret access key', example: '（只顯示一次，貼在密碼欄）', note: '對應的 Secret；存到機密儲存區。不要貼進筆記或 commit 裡。' },
      { id: 's3-enable', name: '啟用此同步', example: '打開開關', note: '一次只能啟用一種同步；要按「儲存並套用」才會生效。' },
    ],
    errors: [
      { symptom: '「S3 endpoint and bucket are required」或缺少 access key', cause: 'Endpoint、Bucket、Access key ID、Secret access key 其中一個是空的。', fix: '四個都填；Access key 不是登入密碼，要到 IAM／R2／MinIO 的 API token 設定建立。' },
      { symptom: 'InvalidAccessKeyId 或 SignatureDoesNotMatch', cause: 'Key 打錯、Secret 過期，或 Region／Endpoint 不匹配。', fix: '重新複製 key pair；R2 的 Region 一律 `auto`；AWS 的 Endpoint 與 Region 要同一個區；MinIO 確認 Region 設定與伺服器相同。' },
      { symptom: 'AccessDenied（HTTP 403）', cause: '這組 key 沒有 ListBucket 或 Get/Put/Delete 權限，或 prefix 不符。', fix: '在 IAM／R2／MinIO policy 加入：ListBucket（bucket）、GetObject、PutObject、DeleteObject（`bucket/notebook/*`）；若你不確定 bucket 是否有 policy，先到服務的權限設定比對。' },
      { symptom: 'NoSuchBucket 或 404', cause: 'Bucket 名稱／Region 填錯，或 bucket 根本不存在。', fix: '用雲端 console 確認 bucket 名字和所在區域；外掛不會自動建立 bucket。' },
      { symptom: '在 Cloudflare R2 一直 403', cause: '用了「R2 API token」以外的 AWS 憑證，或 Region 不是 auto，或 endpoint 少了 account id。', fix: 'R2 → Manage R2 API Tokens → 建立 Object Read & Write token；Endpoint 用 `https://<account_id>.r2.cloudflarestorage.com`；Region 填 `auto`。' },
      { symptom: '同步後找不到檔案', cause: '你到 bucket 根目錄找，但設了「前綴」。', fix: '到 bucket 內的 `notebook/`（或你填的前綴）底下找。前綴不需要事先建立。' },
    ],
  },
};

/** Which guide owns an anchor such as `github-token` or a top-level id. */
export function findGuideSection(anchor) {
  if (typeof anchor !== 'string' || anchor === '') return null;
  if (SETTINGS_GUIDES_ZH_TW[anchor] !== undefined) return anchor;
  for (const [sectionId, guide] of Object.entries(SETTINGS_GUIDES_ZH_TW)) {
    if (guide.fields.some((field) => field.id === anchor)) return sectionId;
  }
  return null;
}
