# Edison Project (`nick1122/edison-project`)

Public repository for **Edison修改器**, **GitHub／本機自動載入殼**, **角色設定檔 (`profiles.json`)**, **本機同步服務 (`edison-local-sync`)**, and **多開監控器 (`edison-monitor`)**.

## 目錄結構
- `Edison修改器-latest.user.js`：主腳本單一最新來源（Tampermonkey 自動載入殼直接抓取此檔）。
- `Edison修改器-GitHub自動載入殼.user.js`：Tampermonkey **GitHub 直連自動載入殼（免 Token）**（支援 0ms 快取秒開、ETag 304 零限額自動比對、`raw.githubusercontent.com` 備援、自動同步 `profiles.json`，並相容本機同步器 `127.0.0.1:38945`）。
- `Edison修改器-本機自動載入殼.user.js`：純本機 `127.0.0.1:38945` 載入殼。
- `edison-local-sync/`：本機同步服務與角色設定檔 `data/profiles.json`（密鑰 `sync-key.json`、`local-sync-config.js`、`secrets.enc.json` 與 `data/backups/` 已由 `.gitignore` 嚴格排除，絕不上傳）。
- `edison-monitor/`：WPF 多開監控器原始碼（`bin/`、`obj/`、`publish/` 與 `.exe` 已排除）。
- `sync-push.bat`：一鍵 `git add` + `commit` + `pull --rebase` + `push` 同步腳本。

## 主機與角色連線

本次發布包含主腳本 7.2.3-gemini 與同步服務，Windows 桌面監控器沿用 2.25.0。桌面單檔版適用於 Windows x64，需安裝 .NET 8 Desktop Runtime。

7.2.3 降低 SSH 握手期間的無效 TCP 連線，通道可用後再同步設定。Windows 中樞建議使用已更新的 Node.js 24 LTS，本版以 24.24.0 驗證。舊核心卡在選角時，若同一帳號與唯一角色、暫存、看門狗和自動登入皆確認有效，持續 15 秒後會在同一分頁重新整理一次。

7.2.2 修正保留舊遊戲核心時的選角介面問題，並區分停留在遊戲畫面的殘留資料與真正的選角畫面。若出現「需重新整理」，請先確認有同一帳號的登入資料，再於非戰鬥時重新整理該分頁一次，以載入新版核心。

7.2.1 修正 SSH 啟動與 WebSocket 重試之間的競態。隧道尚未綁定本機埠時等待 SSH 完成握手，超過 25 秒仍未就緒才中止該次嘗試。已有有效快照的通道斷開時會優先重建，失敗後逐步延長重試間隔。

橋接雙方支援時，僅傳送分頁變動的欄位。若分頁、角色、啟動識別碼或序號不一致，中樞會要求完整快照。傳輸阻塞時將多筆更新合併，等候連線可寫後再傳送最新資料。舊版節點仍使用原有格式。

已啟用自動登入的分頁會先等候遊戲原生重連，45 秒後才執行受保護的復原流程。手動暫停、排隊、被頂號、登入拒絕和 PK 時不強制重試。缺少登入資料或角色名稱有歧義時，請在原分頁處理。

服務成功綁定後會在系統日誌記錄 PID、父程序 PID 及啟動識別碼。可在啟動前指定環境變數 `EDISON_START_REASON` 為 `release`、`manual`、`service` 或 `rollback`。強制結束或斷電可能不產生停止紀錄。

先看「主機」的傳輸狀態，再看該角色的最後回報。主機正常時，單一分頁仍可能停止回報。切換主機篩選、收到心跳或按下主機探測，都不會更新角色的回報時間。

| 狀態 | 判讀與處理 |
| --- | --- |
| WS | 已收到該主機的角色快照。只完成握手或收到 pong 時，仍需等待首份有效快照。 |
| HTTP 備援 | 角色快照由 HTTP 提供，背景會繼續重連 WS。若資料持續更新，可先保留現有 SSH 隧道。 |
| 重連中／離線 | 中樞超過 12 秒沒有取得新的主機快照時停止向該節點派送角色指令。斷線期間最多保留上次角色清單 95 秒供辨識。 |
| 單一角色過期 | 超過 30 秒沒有實際角色回報，請檢查該分頁。若整台主機的角色同時過期，先檢查主機同步服務與連線。 |

同一分頁切換角色時會重新建立背包、寵物等資料，舊角色的排隊指令不會交給新角色。分頁回報使用遞增序號 `reportSeq`，中樞透過 `bootId` 分辨同步服務重啟。每台遠端主機請使用不同的節點 ID，批次指令只轉送到直連主機。舊版服務與腳本仍能連線，完整的排序保護和轉送限制需要兩端一起更新。

套用時請保留各機原有的 `data/` 設定與金鑰，更新各機的同步服務、網頁指揮台及主腳本後，重新啟動服務、改用新建置的桌面監控器，再刷新指揮台及遊戲分頁。相同版號的腳本不會觸發節點自動升版。使用 GitHub 載入殼時需確認來源已包含更新。

連線回歸測試使用本機臨時連接埠和模擬資料。可在專案根目錄執行 `node --test Edison-monitor-connection.test.js edison-local-sync/test/monitor-connection.test.js edison-local-sync/test/web-connection.test.js`。桌面版使用 `dotnet run --project tests/RosterView -c Release`。

## 主控角色清單

桌面版 2.25.0 提供「總覽」「練功」「收益」「完整」四種欄位配置。「完整」包含裝置及 IP。勾選欄與角色名稱固定在左側，橫向捲動時仍能確認操作對象。點擊角色、練功、狀態、生命、經驗或金幣欄名即可排序，再點一次反轉方向。排序選單旁的箭頭也可切換方向。桌面版將排序、方向、欄位配置和緊湊模式存於 `%LOCALAPPDATA%\EdisonMonitor\roster.json`，網頁版在瀏覽器記住自己的排序。

- 排查卡點時選「異常優先」或「練功狀態」，可先看死亡、失聯、低血量或重新尋路中的角色。
- 「練功距離」只比較同圖且有距離資料的角色。未知值與跨地圖角色排在最後。「角色名稱」依自然順序排列，例如角色 2 排在角色 10 前。
- 「勾選優先」只改變顯示順序。操作範圍仍由角色勾選與「僅勾選」設定決定。

## 練功點設置與事件日誌

更新服務時請一併保留同目錄的 `spot-runtime.js`、`monitor-log.js`、`ai-engine.js` 和 `monitor-web.html`。重新啟動同步服務和監控器，再重新整理網頁指揮台及遊戲分頁。使用 GitHub 載入殼時請核對分頁的腳本版本，本機檔案變更不會自動發佈到 GitHub。

1. 在「練功點設置」選角色、主點及 AUTO 模式。可另設備用點、排程、抵達半徑及偏離上限。
2. 按「啟動／繼續」執行勾選範圍。若原本守衛總開關已關閉，只會啟動這次指定的角色。要恢復所有已啟用角色的進圖守衛，可手動關閉再開啟總開關。
3. 角色列表可查看移動階段、剩餘格數、等待條件、修復次數和重試倒數。首次到點使用抵達半徑，之後才允許在守點範圍內活動。選「僅移動」時到點不開 AUTO。
4. 「暫停」中止本次移動與 AUTO，在同一次服務運作期間保留主備點和返場計數。「停止」另會清除本輪進度，重設至主點。兩者都保留練功設定，服務重啟後維持暫停或停止。若分頁離線，請查看日誌確認指令是否送達。

### 移動與動作銜接

每次出發先檢查直達路線。遇到長牆時會擴大搜尋，走到一半會核對目前座標和剩餘步數，路線仍有效就繼續。臨時有角色擋路時，「標準擬人」會先讓行約 320 毫秒，「舒緩擬人」約 480 毫秒，仍受阻就繞路。快速模式或關閉擬人操作時直接重新規劃。擊殺後短暫等待只適用於確認目標已死亡並切換至普通目標時。新目標、受傷、移動及高優先任務可中斷休息。手動指派的新行程會取代尚未執行的舊練功移動。

### 卡點排查

桌面版按 **Alt+J** 或從角色右鍵選單開啟日誌。網頁版按 **Alt+8**。先篩選角色和時間，再選「警告」或「錯誤」。同一筆移動可用 `cmdId` 搜尋，檢查當時地圖、座標、目標、距離、重試次數和原因。暫停更新只會凍結畫面，服務仍會記錄新事件。桌面版匯出目前一頁，網頁版匯出已載入的紀錄。分享前請確認角色名稱和座標適合公開。

| 事件代碼 | 判斷與處理 |
| --- | --- |
| `stationary` | 持續回報移動中，座標未變達 15 秒。傳送或落點確認放寬至 35 秒。 |
| `detour` | 雖然直線距離沒有縮短，但最近 45 秒仍在持續前往新的位置。保留目前路線，整趟行程上限為 420 秒。 |
| `loop`、`no-progress` | 反覆繞圈，或同圖 90 秒未接近目標且沒有持續繞行的跡象。停止舊行程並重新規劃。 |
| `hunt-stalled` | 到位後仍有行走或尋路失敗訊號，30 秒內無位移、擊殺、經驗或拾取進展。正常定點站樁不觸發。 |
| `no-start`、`interrupted`、`unreachable` | 派發後沒有開始、途中中斷或客戶端回報無法抵達。檢查地圖、座標、傳送條件和角色資源。 |
| `auto-failed` | 到位後連續三次補開指定 AUTO 仍未確認，進入復原流程。 |
| `fallback` | 已設定達上限改走備用點，且備用點有效。若備用點也達上限，角色轉為受阻並等待處理。 |

一般重試間隔從 5 秒逐步增加至最多 45 秒。連續失敗預設上限為 5 次，達上限且未設定可用的備用策略時會停止派發。修正設定後按「啟動」即可重試。診斷依賴新鮮的角色回報，失聯分頁無法即時確認。

日誌在本機 `edison-local-sync/data/monitor-events.log`，達 4 MiB 後輪替至 `monitor-events.previous.log`。畫面最多查詢最近 5,000 筆。測試可在專案根目錄執行 `node --test Edison-spot-navigation.test.js Edison-route-continuity.test.js Edison-natural-actions.test.js edison-local-sync/test/spot.test.js edison-local-sync/test/monitor-roster.test.js`，使用模擬地圖及獨立暫存資料夾。桌面排序另用 `dotnet run --project tests/RosterSort -c Release` 驗證。在 Windows 上可用 `dotnet run --project tests/RosterView -c Release` 檢查 WPF 版面、點擊欄名、勾選與捲動位置，測試期間不開啟正式監控視窗。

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
