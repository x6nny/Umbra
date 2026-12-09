@echo off
setlocal EnableExtensions
title Umbra - Build Installer
cd /d "%~dp0"

echo.
echo  ==============================================
echo    Umbra - build the Windows installer
echo  ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js is not installed. Get the LTS version from https://nodejs.org
  echo  then run this file again.
  start "" "https://nodejs.org"
  pause
  exit /b 1
)
for /f "tokens=1 delims=v." %%a in ('node -v') do set NODE_MAJOR=%%a
if %NODE_MAJOR% LSS 18 (
  echo  Your Node.js is too old ^(need version 18 or newer^). Update it from https://nodejs.org
  pause
  exit /b 1
)

echo  [1/4] Installing the build tools ^(the first time takes a few minutes^)...
call npm install --no-audit --no-fund
if errorlevel 1 goto :fail
if not exist "node_modules\electron\dist\electron.exe" (
  echo        Downloading Electron...
  call node node_modules\electron\install.js
  if errorlevel 1 goto :fail
)

echo.
echo  [2/4] Packing Umbra into Umbra.exe...
call npm run pack
if errorlevel 1 goto :fail

echo.
echo  [3/4] Building the installer...
call node build\make-installer.js
if errorlevel 1 (
  echo.
  echo  The custom installer couldn't be built ^(see above^). Making the standard installer instead...
  call npm run dist:nsis
  if errorlevel 1 goto :fail
)

echo.
echo  [4/4] Done!
for %%f in ("dist\Umbra-Setup-*.exe") do echo        Installer: %%~ff
echo        App folder: %~dp0dist\win-unpacked\Umbra.exe
echo.
if /i "%~1"=="/nopause" exit /b 0
explorer "%~dp0dist"
pause
exit /b 0

:fail
echo.
echo  The build failed - see the messages above.
echo  If it mentions "symbolic link" or "winCodeSign", run this file once as administrator.
if /i not "%~1"=="/nopause" pause
exit /b 1
