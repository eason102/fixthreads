# CLAUDE.md

FixThreads：把 Threads 連結轉成帶有 OG／Twitter meta 與 Discord component embed 的 HTML，讓 Discord、Telegram 等能顯示預覽。沒有 UI，一般瀏覽器會被 meta refresh 導回 threads.com。

這是 `seriaati/fixthreads` 的 fork，會不定期合併 upstream。合併時要保留本 fork 的差異（見下方「與 upstream 的差異」）。

## 測試與部署慣例

- **測試在 cloud session 進行**，不要拿正式環境來試。
- **正式環境**在 ssh 別名 `a1-free` 的主機上。這個別名只存在於擁有者的 Mac，cloud session 無法直接連線，需要經由該 Mac。
- 流程：開 PR → 測試 → 檢查通過 → 合併 → 部署，不需逐次詢問擁有者。repo 沒有 CI，檢查要自己跑：型別檢查、實際啟動並用真實貼文測試。其他正式環境變更（例如刪除資料、改機密）仍要先取得同意。
- 不要用 `bun run docker` 部署：`build.sh` 會先刪除本機 image，再建置 `linux/amd64` 並推送到 upstream 的 `ghcr.io/seriaati/fixthreads`。
- `config/`、`generated/`、`.env` 都不會進 image（見 `.dockerignore`），須由執行環境提供。

### 正式環境（2026-12-31 查證）

- 主機為 arm64，用 Docker Compose 執行，project、service、容器名稱都是 `fixthreads`，重啟策略 `unless-stopped`。
- 程式碼在 `~/code/fixthreads`，追蹤本 repo 的 `main`，image 在主機上以 `build: .` 建置。
- `compose.yaml` 與 `update.sh` 在 repo 裡，不要直接在主機上修改，否則 `update.sh` 會中止。機密放主機的 `.env`（不進 git，格式見 `.env.example`）。
- 只綁定 `127.0.0.1:3000`。對外網域是 `threads.210403.xyz`，主機上有 Cloudflare Tunnel 在執行，推測由它對外。`Host` 必須原樣傳到服務，oEmbed 與 `/m/` 連結都用它組成。
- `./config` 以唯讀掛載、`./generated` 以可寫掛載，重建容器不會遺失。
- compose 只傳入 `THREADS_SESSION_ID`，值來自 `.env`，沒填就等於停用。其他環境變數都沒有設定。

沒有自動部署，合併到 `main` 後要在主機上手動更新：

```bash
ssh a1-free
cd ~/code/fixthreads && ./update.sh
curl -s http://127.0.0.1:3000/health
```

`update.sh` 會在有本機修改或無法快轉時中止，否則執行 `git pull --ff-only` 與 `docker compose up -d --build`。已是最新 commit 時直接結束、不重建，所以只改 `.env` 時要另外執行 `docker compose up -d`。它不檢查 `/health`，也不會自動退版。

## 指令

使用 Bun（不是 npm／pnpm），直接執行 TypeScript，沒有編譯步驟。

```bash
bun install --frozen-lockfile
bun run dev               # 監看模式，固定 port 3000
bun run start
bunx tsc --noEmit -p .    # 型別檢查
```

- 沒有自動化測試，也沒有 lint script。
- `tsc` 目前有 4 個既有錯誤（`findPost.ts` 3 個、`ratelimit.ts` 1 個），改動後不應增加。

手動驗證：

```bash
curl -s localhost:3000/health
curl -si localhost:3000/t/<貼文代碼>
curl -si localhost:3000/@<帳號>
curl -si localhost:3000/share/<分享代碼>
```

抓取失敗時一樣回 302 到 threads.com，所以 302 不代表成功；成功是 200 加 HTML，失敗原因看伺服器 log。
若 cloud session 的網路設定擋住 `www.threads.com`，log 會出現 `Proxy refused to open a tunnel: 403`，這是環境問題，不是程式錯誤。此時仍可測 `/health`、`/oembed`，或直接呼叫 `renderComponentEmbed()`。

## 架構

`src/index.ts` → `src/controllers/` → `src/utils/fetch/` → `src/utils/renderSeo.ts`

| 路由 | 用途 |
| --- | --- |
| `/t/:post`、`/:username/post/:post` | 貼文 |
| `/share/:share` | 分享連結，先由 `resolveShare.ts` 解析成貼文代碼 |
| `/@:username` | 個人檔案 |
| `/m/:post/:file` | 媒體短網址，轉址到真正的 CDN URL |
| `/oembed`、`/health` | oEmbed、健康檢查 |

貼文依序嘗試三個來源（`findPost.ts`），後兩者都轉成 GraphQL 的格式，共用同一套解析：

1. 匿名 GraphQL。遇到 429 進入 cooldown（15 分鐘起，逐次加倍，上限 6 小時），期間直接走後備來源。2026-12 起此查詢會回 `data: null`。
2. 官方 embed 頁（`findPostEmbed.ts`）。
3. 帶 `THREADS_SESSION_ID` 的登入頁面（`findPostLoggedIn.ts`）。刻意不走 proxy，讓 session 維持同一個 IP。

`igLogin.ts` 的帳密登入目前只有 `findUser.ts` 使用。

快取：貼文與使用者 6 小時、分享連結不過期，都只在記憶體；媒體 URL 由 `mediaStore.ts` 另存到 `generated/media.json`，重新部署時要保留 `generated/`，舊 embed 的媒體才不會失效。

## 設定

| 名稱 | 用途 |
| --- | --- |
| `API_PROXY` | 抓取貼文與解析分享連結用的 proxy（使用者查詢不走） |
| `PROXIES` | 影片 proxy 的主機名稱，逗號分隔，不含 `https://` |
| `THREADS_SESSION_ID` | 已登入瀏覽器的 `sessionid` cookie，讀取需登入的貼文 |
| `config/users.json` | Instagram 帳密，格式見 `config/users.example.json` |

以上機密與 `generated/token.json` 不可 commit，也不可印到 log。

## 修改時注意

- 貼文與使用者頁面找不到或出錯時，轉址到 threads.com，不要回 4xx／5xx。例外：確認已失效的分享連結由 `renderNotFound.ts` 回傳卡片，其 description 必須以 `Post not found` 開頭，rinai-link-bot 的監控靠它判斷。
- Discord component embed 上限 3,000 bytes，超過會整個失效。新增欄位要走 `renderComponentEmbed.ts` 的 `LEVELS` 與長度計算，媒體一律用 `/m/` 短網址。
- `renderSeo()` 會改寫傳入的物件，快取資料必須先複製再傳入。
- 只快取成功的查詢，避免暫時性錯誤被固定下來。
- 貼文代碼轉數字 ID 使用自訂字母表與 BigInt，不要用 `atob`。
- `ContentProps` 等型別是 `src/types/application.d.ts` 的全域宣告，不需 import。

## 與 upstream 的差異

合併 upstream 時保留：

- `findPost.ts`：匿名 GraphQL 的 cooldown；連到 Instagram Reel 的貼文改用自架的 `ig.210403.xyz` 取得影片。
- `mediaStore.ts`：媒體 URL 存檔、過期前更新、查詢失敗時沿用舊 URL。
- `resolveShare.ts`、`renderNotFound.ts`：失效分享連結的卡片。
- `igLogin.ts`：獨立取得密碼金鑰，錯誤 log 遮蔽帳密。
- `renderComponentEmbed.ts`：不顯示頭像，讓版面一致。
- `posts.ts`：轉址時去除重複的 `@`。
