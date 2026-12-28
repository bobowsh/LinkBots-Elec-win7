@echo off
rem LEW offline upgrade package - Windows wrapper.
rem Double-click = DRY RUN (lists what would change, writes nothing).
rem To install: install.cmd -Root "D:\LinkBots"
setlocal
set "PS1=%~dp0install.ps1"
if "%~1"=="" goto dryrun

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [FAIL] install exit code %RC%
pause
exit /b %RC%

:dryrun
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -DryRun
set "RC=%ERRORLEVEL%"
echo.
echo ---------------------------------------------------------------
echo  This was a DRY RUN. Nothing was written.
echo  To install (default root D:\LinkBots):
echo      install.cmd -Root "D:\LinkBots"
echo ---------------------------------------------------------------
pause
exit /b %RC%
