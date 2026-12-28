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
  set "MSG=sync: update edison script (!TS!)"
)

REM Safe explicit allowlist: NEVER auto-stage data\profiles.json, secrets.enc.json, keys.json or remote-nodes.json!
git add -- ^
  ".gitignore" ^
  "Edison修改器-latest.user.js" ^
  "Edison-spot-navigation.test.js" ^
  "Edison修改器-GitHub自動載入殼.user.js" ^
  "Edison修改器-本機自動載入殼.user.js" ^
  "EdisonMonitor.exe" ^
  "sync-push.bat" ^
  "edison-local-sync/server.js" ^
  "edison-local-sync/spot-runtime.js" ^
  "edison-local-sync/monitor-log.js" ^
  "edison-local-sync/test/spot.test.js" ^
  "edison-local-sync/ai-engine.js" ^
  "edison-local-sync/monitor-web.html" ^
  "edison-monitor/App.xaml" ^
  "edison-monitor/App.xaml.cs" ^
  "edison-monitor/MainWindow.xaml" ^
  "edison-monitor/MainWindow.xaml.cs" ^
  "edison-monitor/MainWindow.Logs.cs" ^
  "edison-monitor/MainWindow.Analytics.cs" ^
  "edison-monitor/MainWindow.System.cs" ^
  "edison-monitor/CharSpotEditorWindow.xaml" ^
  "edison-monitor/CharSpotEditorWindow.xaml.cs" ^
  "edison-monitor/CharSpotManagerWindow.xaml" ^
  "edison-monitor/CharSpotManagerWindow.xaml.cs" ^
  "edison-monitor/HumanSettingsWindow.xaml" ^
  "edison-monitor/HumanSettingsWindow.xaml.cs" ^
  "edison-monitor/AccountVisibilityWindow.xaml" ^
  "edison-monitor/AccountVisibilityWindow.xaml.cs" ^
  "edison-monitor/GroupAutoSettingsWindow.xaml" ^
  "edison-monitor/GroupAutoSettingsWindow.xaml.cs" ^
  "edison-monitor/Models.cs" ^
  "edison-monitor/ChromiumController.cs" ^
  "edison-monitor/EdisonMonitor.csproj" 2>nul

git diff --cached --quiet
if !errorlevel!==0 (
  echo [提示] 目前沒有任何白名單檔案的新變更需要提交，檢查遠端同步...
  git pull --rebase origin main
  git push origin main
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
