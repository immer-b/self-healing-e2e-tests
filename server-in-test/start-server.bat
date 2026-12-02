@echo off
setlocal EnableExtensions
REM ------------------------------------------------------------------
REM  start-server.bat [port] [nobuild]
REM    port     port to listen on (default 3000)
REM    nobuild  skip "vite build" and start from the existing dist\client
REM
REM  Starts server-in-test with test-support routes ON (same as
REM  "npm run serve") in its own window, then waits for /healthz.
REM ------------------------------------------------------------------
cd /d "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=3000"
set "MODE=%~2"

REM --- already running? ---------------------------------------------
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo [start-server] Something is already listening on port %PORT%.
  echo [start-server] Run stop-server.bat %PORT% first.
  exit /b 1
)

REM --- dependencies -------------------------------------------------
if not exist "node_modules\" (
  echo [start-server] node_modules missing - running npm install...
  call npm install || exit /b 1
)

REM --- launch in a separate window ----------------------------------
if /I "%MODE%"=="nobuild" (
  if not exist "dist\client\" (
    echo [start-server] dist\client not found - cannot use nobuild. Run without it.
    exit /b 1
  )
  echo [start-server] Starting on port %PORT% without build...
  start "server-in-test:%PORT%" cmd /k "set PORT=%PORT%&& npx tsx src/server/index.ts --test-routes"
) else (
  echo [start-server] Building and starting on port %PORT%...
  start "server-in-test:%PORT%" cmd /k "set PORT=%PORT%&& npm run serve"
)

REM --- wait for health check (max ~90 s) ----------------------------
set /a TRIES=0
:wait
set /a TRIES+=1
curl -s -o nul -f "http://localhost:%PORT%/healthz" && goto up
if %TRIES% GEQ 90 goto timeout
ping -n 2 127.0.0.1 >nul
goto wait

:up
echo [start-server] Server is up: http://localhost:%PORT%
echo [start-server]   Hotel : http://localhost:%PORT%/
echo [start-server]   Login : http://localhost:%PORT%/login/
echo [start-server]   Query : http://localhost:%PORT%/query/
echo [start-server]   Report: http://localhost:%PORT%/report/
exit /b 0

:timeout
echo [start-server] Server did not answer /healthz within 90 s. Check the "server-in-test:%PORT%" window.
exit /b 1
