@echo off
setlocal
for %%I in ("%~dp0..\..") do set "ROOT=%%~fI"
set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
set "PNPM_CJS=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.cjs"
set "npm_config_cache=%ROOT%\.cache\npm"
set "XDG_CACHE_HOME=%ROOT%\.cache\xdg"
set "TEMP=%ROOT%\.cache\tmp"
set "TMP=%ROOT%\.cache\tmp"
if not exist "%ROOT%\.cache\npm" mkdir "%ROOT%\.cache\npm"
if not exist "%ROOT%\.cache\xdg" mkdir "%ROOT%\.cache\xdg"
if not exist "%ROOT%\.cache\tmp" mkdir "%ROOT%\.cache\tmp"
if not exist "%ROOT%\.pnpm-store" mkdir "%ROOT%\.pnpm-store"
if /I "%~1"=="install" goto local_store
if /I "%~1"=="add" goto local_store
if /I "%~1"=="i" goto local_store
if /I "%~1"=="remove" goto local_store
if /I "%~1"=="update" goto local_store
if /I "%~1"=="store" goto local_store
"%NODE_EXE%" "%PNPM_CJS%" %*
exit /b %ERRORLEVEL%
:local_store
"%NODE_EXE%" "%PNPM_CJS%" --store-dir "%ROOT%\.pnpm-store" %*
exit /b %ERRORLEVEL%
