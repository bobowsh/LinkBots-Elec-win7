@echo off
rem LinkBots-Elec-win7 pnpm shim: the Host's PATH reaches this before the machine's own tools, so
rem `pnpm` (dsh-plugin-manager's default pnpmCommand) is the bundled pnpm under primary-runtime.
rem %~dp0 is resources\app\src\shims\ in an install and src\shims\ in the repository.
setlocal
set "NODE=%~dp0..\..\..\..\runtime\primary-runtime\dependencies\node\bin\node.exe"
set "PNPM=%~dp0..\..\..\..\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.mjs"
"%NODE%" --expose-internals "%PNPM%" %*
exit /b %ERRORLEVEL%
