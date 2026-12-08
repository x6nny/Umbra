@echo off
rem Opens the editor in Chrome or Edge (they support saving straight to folders).
set "PAGE=%~dp0index.html"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>nul && (start "" chrome "%PAGE%" & exit /b 0)
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>nul && (start "" chrome "%PAGE%" & exit /b 0)
start "" msedge "%PAGE%"
exit /b 0
