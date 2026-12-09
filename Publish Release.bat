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
echo.

where node >nul 2>nul
if errorlevel 1 ( echo  Node.js is not installed. & pause & exit /b 1 )
for /f "usebackq delims=" %%v in (`node -p "require('./package.json').version"`) do set "VERSION=%%v"
for /f "usebackq delims=" %%r in (`node -p "(require('./package.json').umbra||{}).updateRepo||'x6nny/Umbra'"`) do set "REPO=%%r"
for /f "usebackq delims=" %%l in (`node build\release.js latest`) do set "LATEST=%%l"

echo  This version:   %VERSION%   ^(package.json^)
echo  On GitHub:      %LATEST%   ^(newest release of %REPO%^)
echo.

rem ---- the version has to be higher than what's already released ----
set "REPLACE="
if "%LATEST%"=="none" goto :versionok
if "%LATEST%"=="unknown" (
  echo  Couldn't reach GitHub to check the newest release. Make sure %VERSION% is higher than it.
  echo.
  goto :versionok
)
for /f "usebackq delims=" %%c in (`node build\release.js compare %VERSION% %LATEST%`) do set "CMP=%%c"
if "%CMP%"=="newer" goto :versionok
if "%CMP%"=="same" (
  echo  v%VERSION% is already released. Installed copies only update to a HIGHER version.
  choice /c PMJRC /n /m "  Raise it: [P]atch  [M]inor  ma[J]or,  [R]eplace the installer on v%VERSION%, or [C]ancel: "
  if errorlevel 5 exit /b 1
  if errorlevel 4 ( set "REPLACE=1" & goto :versionok )
) else (
  echo  package.json ^(%VERSION%^) is LOWER than the newest release ^(%LATEST%^).
  echo  Installers built now would install an older version, so the version has to go up first.
  choice /c PMJC /n /m "  Raise it: [P]atch  [M]inor  ma[J]or, or [C]ancel: "
  if errorlevel 4 exit /b 1
)
set "BUMP=patch"
if errorlevel 3 set "BUMP=major"
if not errorlevel 3 if errorlevel 2 set "BUMP=minor"
for /f "usebackq delims=" %%n in (`node build\release.js bump !BUMP! %LATEST%`) do set "VERSION=%%n"
echo.
echo  package.json is now version !VERSION!.

:versionok
set "SETUP=dist\Umbra-Setup-%VERSION%.exe"

rem ---- the installer must contain this version: rebuild when it doesn't ----
for /f "usebackq delims=" %%b in (`node build\release.js built`) do set "BUILT=%%b"
if not exist "%SETUP%" set "NEEDBUILD=1"
if not "%BUILT%"=="%VERSION%" set "NEEDBUILD=1"
if defined NEEDBUILD (
  echo.
  echo  Building Umbra %VERSION% first ^(the current build is %BUILT%^)...
  call "Build Installer.bat" /nopause
  if errorlevel 1 goto :fail
  for /f "usebackq delims=" %%b in (`node build\release.js built`) do set "BUILT=%%b"
)
if not exist "%SETUP%" ( echo  %SETUP% wasn't created. & goto :fail )
if not "%BUILT%"=="%VERSION%" ( echo  The build contains version %BUILT%, not %VERSION%. & goto :fail )

echo.
echo  Installer: %SETUP%  ^(version %BUILT%^)
echo.

where gh >nul 2>nul
if errorlevel 1 goto :manual

gh auth status >nul 2>nul
if errorlevel 1 (
  echo  Sign in to GitHub first ^(a browser window will open^)...
  gh auth login --web --git-protocol https
  if errorlevel 1 goto :fail
)

if defined REPLACE (
  gh release upload "v%VERSION%" "%SETUP%" --repo "%REPO%" --clobber
  if errorlevel 1 goto :fail
  rem remove other installers from that release, so only the right one is offered
  for /f "usebackq delims=" %%a in (`gh release view "v%VERSION%" --repo "%REPO%" --json assets --jq ".assets[].name"`) do (
    if /i not "%%a"=="Umbra-Setup-%VERSION%.exe" (
      echo %%a| findstr /i /r "^Umbra-Setup-.*\.exe$" >nul && gh release delete-asset "v%VERSION%" "%%a" --repo "%REPO%" -y
    )
  )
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
echo  Published. Installed copies of Umbra will offer %VERSION% the next time they check.
start "" "https://github.com/%REPO%/releases/tag/v%VERSION%"
pause
exit /b 0

:manual
echo  The GitHub CLI ^(gh^) isn't installed, so GitHub will open in your browser.
if defined REPLACE (
  echo  There: edit release v%VERSION%, delete its old installer, and drag in %SETUP%.
  start "" "https://github.com/%REPO%/releases/tag/v%VERSION%"
) else (
  echo  There: keep the tag exactly v%VERSION%, add notes ^(release-notes.md^), drag in %SETUP%, then "Publish release".
  echo  The tag and the installer must have the same version, or the update won't change anything.
  start "" "https://github.com/%REPO%/releases/new?tag=v%VERSION%&title=Umbra%%20%VERSION%"
)
echo  ^(To publish with one click next time, install the GitHub CLI from https://cli.github.com^)
echo.
explorer /select,"%~dp0%SETUP%"
pause
exit /b 0

:fail
echo.
echo  Publishing stopped - see the messages above.
pause
exit /b 1
