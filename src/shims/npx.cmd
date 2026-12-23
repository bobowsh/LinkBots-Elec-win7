@echo off
rem LinkBots-Elec-win7 npx shim: @kadaliao/dsh-bots starts many apps with `npx -y <pkg>`; this runs
rem the bundled pnpm's dlx instead (no Node.js / npm on the machine needed).
setlocal
set "NODE=%~dp0..\..\..\..\runtime\primary-runtime\dependencies\node\bin\node.exe"
"%NODE%" "%~dp0npx.mjs" %*
exit /b %ERRORLEVEL%
