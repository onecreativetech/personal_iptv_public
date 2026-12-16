@echo off
rem Double-click this file in Explorer to start the player and open it in your browser.
title Private TV Player
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org ^(version 18 or newer^) and try again.
  pause
  exit /b 1
)
rem Torrent support uses one library (WebTorrent). Install it the first time.
if not exist node_modules\webtorrent (
  echo Installing torrent support ^(one time^)...
  call npm install --omit=dev --no-audit --no-fund || echo Could not install torrent support. Everything else still works.
)
if "%PORT%"=="" set PORT=8787
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:%PORT%'"
node server.js
pause
