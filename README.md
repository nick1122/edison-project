# Edison Project (`nick1122/edison-project`)

Private repository for **Edison修改器**, **本機／GitHub 自動載入殼**, **角色設定檔 (`profiles.json`)**, **本機同步服務 (`edison-local-sync`)**, and **多開監控器 (`edison-monitor`)**.

## 目錄結構
- `Edison修改器-latest.user.js`：主腳本單一最新來源（Tampermonkey 自動載入殼直接抓取此檔）。
- `Edison修改器-GitHub自動載入殼.user.js`：Tampermonkey **GitHub 私人 Repo 直連自動載入殼**（支援 0ms 快取秒開、GitHub 自動比對更新、一鍵／自動同步 `profiles.json`，並相容本機同步器 `127.0.0.1:38945`）。
- `Edison修改器-本機自動載入殼.user.js`：純本機 `127.0.0.1:38945` 載入殼。
- `edison-local-sync/`：本機同步服務與角色設定檔 `data/profiles.json`（密鑰 `sync-key.json`、`local-sync-config.js`、`secrets.enc.json` 與 `data/backups/` 已由 `.gitignore` 嚴格排除，絕不上傳）。
- `edison-monitor/`：WPF 多開監控器原始碼（`bin/`、`obj/`、`publish/` 與 `.exe` 已排除）。
- `sync-push.bat`：一鍵 `git add` + `commit` + `pull --rebase` + `push` 同步腳本。

## 竄改猴（Tampermonkey）首次安裝步驟
1. 在 Tampermonkey 新增腳本，貼上 `Edison修改器-GitHub自動載入殼.user.js` 並儲存（並停用舊的單檔版 `Edison修改器` 以免重複載入）。
2. 到 GitHub 建立一組最小權限 **Fine-grained Personal Access Token**：
   - 路徑：GitHub 右上角頭像 → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**
   - **Repository access**：選擇 **Only select repositories** → 勾選 `nick1122/edison-project`
   - **Repository permissions** → **Contents**：設為 **Read-only**
   - 產生並複製 `github_pat_...`
3. 打開遊戲頁面（`s2.webl1.com` / `s3.webl1.com`），右上角會出現設定框，貼入剛剛的 Token 並按「驗證並儲存」，即可 0ms 快取秒開並自動抓 GitHub 最新版！
4. 之後隨時可在 Tampermonkey 圖示選單使用：
   - `🔄 立即檢查 GitHub 腳本更新`
   - `📥 立即從 GitHub 拉取設定檔 (profiles.json)`
   - `🔑 設定／更換 GitHub Token 與來源模式`

## 日常修改與推送流程
1. 修改 `Edison修改器-latest.user.js`（或本機同步器已更新 `edison-local-sync/data/profiles.json`）。
2. 雙擊 `sync-push.bat`（或在終端機執行 `git add -A && git commit -m "..." && git push`）。
3. 遊戲頁面按 `F5` 重新整理，竄改猴即自動從 GitHub 抓最新版並更新！
