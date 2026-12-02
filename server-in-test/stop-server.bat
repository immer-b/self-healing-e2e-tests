@echo off
setlocal EnableExtensions EnableDelayedExpansion
REM ------------------------------------------------------------------
REM  stop-server.bat [port]
REM    port  port the server listens on (default 3000)
REM
REM  Kills the process tree listening on the port and closes the
REM  window opened by start-server.bat.
REM ------------------------------------------------------------------
set "PORT=%~1"
if "%PORT%"=="" set "PORT=3000"

set "FOUND="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  if not "%%P"=="0" if not defined SEEN_%%P (
    set "SEEN_%%P=1"
    set "FOUND=1"
    echo [stop-server] Killing PID %%P on port %PORT%...
    taskkill /PID %%P /T /F >nul 2>&1
  )
)

REM close the console window started by start-server.bat (if still open)
taskkill /FI "WINDOWTITLE eq server-in-test:%PORT%*" /T /F >nul 2>&1

if defined FOUND (
  echo [stop-server] Server on port %PORT% stopped.
) else (
  echo [stop-server] Nothing was listening on port %PORT%.
)
exit /b 0
