@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Umbra - Publish Release
cd /d "%~dp0"

echo.
echo  ==============================================
echo    Umbra - publish a release on GitHub
echo  ==============================================
echo.
echo  Installed copies of Umbra update themselves from the newest GitHub release.
echo  Before running this: raise "version" in package.json, then run Build Installer.bat.
echo.

where node >nul 2>nul
if errorlevel 1 ( echo  Node.js is not installed. & pause & exit /b 1 )
for /f "usebackq delims=" %%v in (`node -p "require('./package.json').version"`) do set "VERSION=%%v"
for /f "usebackq delims=" %%r in (`node -p "(require('./package.json').umbra||{}).updateRepo||'x6nny/Umbra'"`) do set "REPO=%%r"
set "SETUP=dist\Umbra-Setup-%VERSION%.exe"

echo  Version:    %VERSION%
echo  Repository: https://github.com/%REPO%
echo  Installer:  %SETUP%
echo.

if not exist "%SETUP%" (
  echo  %SETUP% doesn't exist yet. Run Build Installer.bat first.
  pause
  exit /b 1
)

where gh >nul 2>nul
if errorlevel 1 goto :manual

gh auth status >nul 2>nul
if errorlevel 1 (
  echo  Sign in to GitHub first ^(a browser window will open^)...
  gh auth login --web --git-protocol https
  if errorlevel 1 goto :fail
)

gh release view "v%VERSION%" --repo "%REPO%" >nul 2>nul
if not errorlevel 1 (
  echo  Release v%VERSION% already exists on GitHub.
  echo  Raise "version" in package.json and rebuild, or replace the installer on that release.
  choice /c RC /n /m "  [R] Replace its installer   [C] Cancel: "
  if errorlevel 2 exit /b 1
  gh release upload "v%VERSION%" "%SETUP%" --repo "%REPO%" --clobber
  if errorlevel 1 goto :fail
  goto :done
)

where git >nul 2>nul
if not errorlevel 1 (
  for /f "delims=" %%n in ('git rev-list --count @{u}..HEAD 2^>nul') do set AHEAD=%%n
  if defined AHEAD if not "!AHEAD!"=="0" (
    echo  Note: you have !AHEAD! commit^(s^) that aren't pushed to GitHub yet.
    echo        The release is made from what's on GitHub, so push first if you want them in it.
    echo.
  )
)

set "NOTES=--generate-notes"
if exist "release-notes.md" set "NOTES=--notes-file release-notes.md"
if exist "release-notes.md" (echo  Release notes: from release-notes.md) else (echo  Release notes: written by GitHub from your commits)
echo.
choice /c YN /n /m "  Publish Umbra %VERSION% now? [Y/N]: "
if errorlevel 2 exit /b 1

gh release create "v%VERSION%" "%SETUP%" --repo "%REPO%" --title "Umbra %VERSION%" %NOTES%
if errorlevel 1 goto :fail

:done
echo.
echo  Published. Installed copies of Umbra will offer the update the next time they check.
start "" "https://github.com/%REPO%/releases/tag/v%VERSION%"
pause
exit /b 0

:manual
echo  The GitHub CLI ^(gh^) isn't installed, so the release page will open in your browser.
echo  There: keep the tag v%VERSION%, add notes, and drag in %SETUP%, then click "Publish release".
echo  ^(To publish with one click next time, install the GitHub CLI from https://cli.github.com^)
echo.
start "" "https://github.com/%REPO%/releases/new?tag=v%VERSION%&title=Umbra%%20%VERSION%"
explorer /select,"%~dp0%SETUP%"
pause
exit /b 0

:fail
echo.
echo  Publishing failed - see the messages above.
pause
exit /b 1
