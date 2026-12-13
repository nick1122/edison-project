@echo off
chcp 65001 >nul
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Edison本機同步服務.lnk"
if exist "%LNK%" (
  del /f /q "%LNK%"
  echo [成功] 已取消開機自動啟動。
) else (
  echo 尚未設定開機自動啟動（找不到捷徑）。
)
pause
