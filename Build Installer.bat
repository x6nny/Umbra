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

rem Inno Setup's compiler (ISCC.exe): PATH, then the usual install folders.
set "ISCC="
for %%I in (ISCC.exe) do if not "%%~$PATH:I"=="" set "ISCC=%%~$PATH:I"
if not defined ISCC if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "%LocalAppData%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LocalAppData%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC (
  echo  Inno Setup 6 is not installed. It makes the installer.
  echo  Install it with:  winget install JRSoftware.InnoSetup
  echo  or download it from https://jrsoftware.org/isdl.php , then run this file again.
  start "" "https://jrsoftware.org/isdl.php"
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
echo  [2/2] Building the installer...
"%ISCC%" /Qp /DAppVersion=%VERSION% installer\umbra.iss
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
