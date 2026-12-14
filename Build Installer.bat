@echo off
setlocal EnableExtensions
title Umbra - Build Installer
cd /d "%~dp0"

echo.
echo  ==============================================
echo    Umbra (GPUI) - build the Windows installer
echo  ==============================================
echo.

where cargo >nul 2>nul
if errorlevel 1 (
  echo  Rust is not installed. Get it from https://rustup.rs then run this file again.
  start "" "https://rustup.rs"
  pause
  exit /b 1
)

rem The version comes from Cargo.toml.
set "VERSION="
for /f "tokens=2 delims== " %%v in ('findstr /b /c:"version = " Cargo.toml') do if not defined VERSION set "VERSION=%%~v"
if not defined VERSION set "VERSION=0.1.0"
echo  Version %VERSION%

echo.
echo  [1/2] Building umbra.exe (release; the first build takes 10-20 minutes)...
cargo build --release
if errorlevel 1 goto :fail

echo.
echo  [2/2] Making the installer...
rem Umbra is its own installer: started with "Setup" in its name it shows the setup screen
rem (and "umbra.exe --uninstall" is the uninstaller), so the setup file is a renamed copy.
if not exist dist mkdir dist
copy /y "target\release\umbra.exe" "dist\Umbra-GPUI-Setup-%VERSION%.exe" >nul
if errorlevel 1 goto :fail

echo.
echo  Done!  dist\Umbra-GPUI-Setup-%VERSION%.exe
echo.
echo  To publish an update: raise "version" in Cargo.toml, run this file, then attach
echo  dist\Umbra-GPUI-Setup-x.y.z.exe to a GitHub release tagged vx.y.z in the update
echo  repository (Settings, Updates). Installed copies find it and update themselves.
echo.
if /i "%~1"=="/nopause" exit /b 0
explorer "%~dp0dist"
pause
exit /b 0

:fail
echo.
echo  The build failed (see above).
pause
exit /b 1
