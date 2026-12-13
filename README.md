# Edison Project (`nick1122/edison-project`)

Public repository for **Edison修改器**, **GitHub／本機自動載入殼**, **角色設定檔 (`profiles.json`)**, **本機同步服務 (`edison-local-sync`)**, and **多開監控器 (`edison-monitor`)**.

## 目錄結構
- `Edison修改器-latest.user.js`：主腳本單一最新來源（Tampermonkey 自動載入殼直接抓取此檔）。
- `Edison修改器-GitHub自動載入殼.user.js`：Tampermonkey **GitHub 直連自動載入殼（免 Token）**（支援 0ms 快取秒開、ETag 304 零限額自動比對、`raw.githubusercontent.com` 備援、自動同步 `profiles.json`，並相容本機同步器 `127.0.0.1:38945`）。
- `Edison修改器-本機自動載入殼.user.js`：純本機 `127.0.0.1:38945` 載入殼。
- `edison-local-sync/`：本機同步服務與角色設定檔 `data/profiles.json`（密鑰 `sync-key.json`、`local-sync-config.js`、`secrets.enc.json` 與 `data/backups/` 已由 `.gitignore` 嚴格排除，絕不上傳）。
- `edison-monitor/`：WPF 多開監控器原始碼（`bin/`、`obj/`、`publish/` 與 `.exe` 已排除）。
- `sync-push.bat`：一鍵 `git add` + `commit` + `pull --rebase` + `push` 同步腳本。

## 竄改猴（Tampermonkey）一鍵安裝步驟（免 Token）
1. 在瀏覽器直接點擊此網址，Tampermonkey 會自動跳出安裝頁，按 **安裝**：
   https://raw.githubusercontent.com/nick1122/edison-project/main/Edison%E4%BF%AE%E6%94%B9%E5%99%A8-GitHub%E8%87%AA%E5%8B%95%E8%BC%89%E5%85%A5%E6%AE%BC.user.js
2. **停用**舊的單檔版 `Edison修改器` 與舊的 `本機自動載入殼`（避免重複注入）。
3. 直接打開遊戲頁面（`s2.webl1.com` / `s3.webl1.com`），免設 Token 即自動抓取最新腳本與 `profiles.json`！
4. 之後隨時可在 Tampermonkey 圖示選單使用：
   - `🔄 立即檢查 GitHub 腳本更新`
   - `📥 立即從 GitHub 拉取設定檔 (profiles.json)`
   - `⚙ 設定 GitHub Repo 與更新來源模式`

## 日常修改與推送流程
1. 修改 `Edison修改器-latest.user.js`（或本機同步器已更新 `edison-local-sync/data/profiles.json`）。
2. 雙擊 `sync-push.bat`（或直接請助理 commit & push sync）。
3. 遊戲頁面按 `F5` 重新整理，竄改猴即自動從 GitHub 抓最新版！
