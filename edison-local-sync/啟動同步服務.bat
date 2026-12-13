@echo off
chcp 65001 >nul
title Edison 本機角色檔同步服務 (127.0.0.1:38945)
cd /d "%~dp0"
echo 正在啟動 Edison 本機同步服務...
node server.js
pause
