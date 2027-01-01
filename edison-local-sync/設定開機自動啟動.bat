@echo off
chcp 65001 >nul
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET=%~dp0背景靜默啟動.vbs"
set "WORKDIR=%~dp0"
set "LNK=%STARTUP%\Edison本機同步服務.lnk"
powershell -NoProfile -Command "$s=(New-Object -COM WScript.Shell).CreateShortcut($env:LNK); $s.TargetPath='wscript.exe'; $s.Arguments=('\"' + ($env:TARGET -replace '\"','\"\"') + '\"'); $s.WorkingDirectory=$env:WORKDIR; $s.Save()"
if %errorlevel%==0 (
  echo [成功] 已設定開機自動在背景啟動 Edison 本機同步服務！
  echo 捷徑位置：%LNK%
  echo 立即背景啟動服務...
  wscript.exe "%TARGET%"
) else (
  echo [失敗] 無法建立開機啟動捷徑，請手動將「背景靜默啟動.vbs」捷徑放到 Windows 啟動資料夾。
)
pause
