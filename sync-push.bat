@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ======================================================
echo   Edison GitHub Sync (Commit ^& Push)
echo ======================================================

git status -s
echo.

set "MSG=%~1"
if "%MSG%"=="" (
  for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH:mm"') do set "TS=%%i"
  set "MSG=sync: update edison script/profiles (%TS%)"
)

git add -A
git diff --cached --quiet
if %errorlevel%==0 (
  echo [提示] 目前沒有任何新變更需要提交，檢查遠端同步...
  git pull --rebase origin main
  git push origin main
  echo [完成] 已與 GitHub 同步。
  pause
  exit /b 0
)

echo [1/3] 正在提交變更：%MSG%
git commit -m "%MSG%"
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
echo [完成] 已成功同步到 GitHub！竄改猴下次重整即可自動抓取最新版。
pause
