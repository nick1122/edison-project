@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

echo ======================================================
echo   Edison GitHub Sync (Safe Allowlist Commit ^& Push)
echo ======================================================

git status -s
echo.

set "MSG=%~1"
if "!MSG!"=="" (
  for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH:mm"') do set "TS=%%i"
  set "MSG=sync: update edison project (!TS!)"
)

REM Safe explicit allowlist: NEVER auto-stage edison-local-sync/data/*, secrets, keys, or archives!
git add -- ^
  ".gitignore" ^
  ".gitattributes" ^
  "sync-push.bat" ^
  "Edison修改器-latest.user.js" ^
  "Edison修改器-GitHub自動載入殼.user.js" ^
  "Edison修改器-本機自動載入殼.user.js" ^
  "Edison-*.test.js" ^
  "edison-local-sync/server.js" ^
  "edison-local-sync/ai-engine.js" ^
  "edison-local-sync/spot-runtime.js" ^
  "edison-local-sync/chrome-launcher.js" ^
  "edison-local-sync/monitor-log.js" ^
  "edison-local-sync/wsl-mux-win.js" ^
  "edison-local-sync/wsl-mux-linux.pl" ^
  "edison-local-sync/monitor-web.html" ^
  "edison-local-sync/monitor-3d.html" ^
  "edison-local-sync/optimize-win-chrome.ps1" ^
  "edison-local-sync/設定開機自動啟動.bat" ^
  "edison-local-sync/chrome-launch-silent.vbs" ^
  "edison-local-sync/背景靜默啟動.vbs" ^
  "edison-local-sync/test/*.js" ^
  "edison-monitor/*.cs" ^
  "edison-monitor/*.xaml" ^
  "edison-monitor/EdisonMonitor.csproj" ^
  "tests/SpotLogs/*.cs" ^
  "tests/SpotLogs/SpotLogs.csproj"
if errorlevel 1 (
  echo [失敗] git add 發生錯誤，已中止同步。
  pause
  exit /b 1
)

REM Guard: ensure zero files under edison-local-sync/data/ are staged
git diff --cached --name-only | findstr /I /B "edison-local-sync/data/" >nul
if !errorlevel!==0 (
  echo [安全攔截] 偵測到 edison-local-sync/data/ 檔案被暫存，自動取消暫存並中止！
  git reset -- "edison-local-sync/data"
  pause
  exit /b 1
)

git diff --cached --quiet
if !errorlevel!==0 (
  echo [提示] 目前沒有任何白名單檔案的新變更需要提交，檢查遠端同步...
  git pull --rebase origin main
  if errorlevel 1 (
    echo [失敗] git pull --rebase 發生錯誤。
    pause
    exit /b 1
  )
  git push origin main
  if errorlevel 1 (
    echo [失敗] git push 發生錯誤。
    pause
    exit /b 1
  )
  echo [完成] 已與 GitHub 同步。
  pause
  exit /b 0
)

echo [1/3] 正在提交變更：!MSG!
git commit -m "!MSG!"
if errorlevel 1 (
  echo [失敗] git commit 發生錯誤。
  pause
  exit /b 1
)

echo [2/3] 同步遠端最新提交 (git pull --rebase)...
git pull --rebase origin main
if errorlevel 1 (
  echo [失敗] git pull --rebase 發生衝突，請先手動處理。
  pause
  exit /b 1
)

echo [3/3] 正在推送到 GitHub (git push origin main)...
git push origin main
if errorlevel 1 (
  echo [失敗] git push 發生錯誤，請檢查網路或 GitHub 登入狀態。
  pause
  exit /b 1
)

echo.
echo [完成] 已成功安全同步到 GitHub！（本機敏感設定與金鑰不會被誤推）
pause
