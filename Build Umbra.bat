@echo off
rem Builds Umbra (GPUI) in release mode. The first build takes 10-20 minutes.
cd /d "%~dp0"
cargo build --release
if errorlevel 1 (
  echo.
  echo Build failed. Make sure Rust is up to date: rustup update
  pause
  exit /b 1
)
echo.
echo Built target\release\umbra.exe
explorer /select,"%~dp0target\release\umbra.exe"
