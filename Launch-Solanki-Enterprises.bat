@echo off
setlocal
cd /d "%~dp0"

REM Always serve the compiled production frontend, never Vite development mode.
set NODE_ENV=production
set HOST=127.0.0.1
set PORT=3000

if not exist "node_modules\tsx\dist\cli.mjs" (
  echo Dependencies are missing. Please run Setup-Windows.ps1 first.
  pause
  exit /b 1
)

if not exist "dist\index.html" (
  echo Production build is missing. Please run Setup-Windows.ps1 first.
  pause
  exit /b 1
)

REM Open the browser only after the local health endpoint responds.
start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "$url='http://127.0.0.1:3000/api/health'; for ($i=0; $i -lt 30; $i++) { try { $r=Invoke-RestMethod -Uri $url -TimeoutSec 1; if ($r.status -eq 'ok') { Start-Process 'http://127.0.0.1:3000'; exit } } catch {}; Start-Sleep -Seconds 1 }"

echo Starting SOLANKI ENTERPRISES Billing...
echo Keep this window open while using the billing application.
echo Press Ctrl+C in this window to stop the local server.
call npm.cmd start
echo.
echo Billing server stopped.
pause
