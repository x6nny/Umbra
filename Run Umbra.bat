@echo off
rem Builds if needed, then starts Umbra (GPUI).
cd /d "%~dp0"
cargo build --release || (pause & exit /b 1)
start "" "%~dp0target\release\umbra.exe"
