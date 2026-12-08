@echo off
setlocal
title Umbra
cd /d "%~dp0"

set "ELECTRON_EXE=%~dp0node_modules\electron\dist\electron.exe"

if exist "%ELECTRON_EXE%" if exist "node_modules\monaco-editor\min\vs\loader.js" goto launch

where npm >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed, so the desktop app can't be set up yet.
  echo  Opening the browser version instead.
  echo.
  echo  To get the desktop app, install Node.js LTS from https://nodejs.org
  echo  and run this file again.
  echo.
  call "%~dp0Open in Browser.bat"
  pause
  exit /b 0
)

set "NEED_NPM="
if not exist "node_modules\electron\package.json" set "NEED_NPM=1"
if not exist "node_modules\monaco-editor\min\vs\loader.js" set "NEED_NPM=1"
if defined NEED_NPM (
  echo.
  echo  Step 1 of 2: installing packages...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 goto failed
)

if not exist "%ELECTRON_EXE%" (
  echo.
  echo  Step 2 of 2: downloading the desktop app runtime ^(one time, about 100 MB^)...
  echo.
  call node "node_modules\electron\install.js"
  if errorlevel 1 goto failed
)

if not exist "%ELECTRON_EXE%" goto failed

:launch
start "" "%ELECTRON_EXE%" "%~dp0."
exit /b 0

:failed
echo.
echo  Setup didn't finish. Check your internet connection and run this file again.
echo  You can also use "Open in Browser.bat" in the meantime.
echo.
pause
exit /b 1
