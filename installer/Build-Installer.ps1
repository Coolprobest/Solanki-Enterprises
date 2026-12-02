$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$root = (Get-Location).Path
$payload = Join-Path $PSScriptRoot 'payload'
$app = Join-Path $payload 'app'
if (Test-Path $payload) { Remove-Item $payload -Recurse -Force }
New-Item -ItemType Directory -Path $app -Force | Out-Null
$node = (Get-Command node.exe -ErrorAction Stop).Source
Copy-Item -LiteralPath $node -Destination (Join-Path $app 'node.exe')
Copy-Item -LiteralPath (Join-Path $root 'node_modules') -Destination (Join-Path $app 'node_modules') -Recurse
Copy-Item -LiteralPath (Join-Path $root 'dist') -Destination (Join-Path $app 'dist') -Recurse
Copy-Item -LiteralPath (Join-Path $root 'server') -Destination (Join-Path $app 'server') -Recurse
Copy-Item -LiteralPath (Join-Path $root 'src\shared') -Destination (Join-Path $app 'src\shared') -Recurse
if (Test-Path (Join-Path $root 'src\assets')) {
  Copy-Item -LiteralPath (Join-Path $root 'src\assets') -Destination (Join-Path $app 'src\assets') -Recurse
}
Copy-Item -LiteralPath (Join-Path $root 'server.ts') -Destination (Join-Path $app 'server.ts')
Copy-Item -LiteralPath (Join-Path $root 'tsconfig.json') -Destination (Join-Path $app 'tsconfig.json')
$launcher = @'
@echo off
setlocal
cd /d "%~dp0app"
set "NODE_ENV=production"
set "HOST=127.0.0.1"
set "PORT=3000"
set "DB_DIR=%LOCALAPPDATA%\SOLANKI ENTERPRISES\data"
set "DB_PATH=%DB_DIR%\solanki_billing.db"
if not exist "%DB_DIR%\backups" mkdir "%DB_DIR%\backups"
if not exist "node.exe" (echo Bundled Node.js runtime is missing. Please reinstall.& pause& exit /b 1)
if not exist "node_modules\tsx\dist\cli.mjs" (echo Runtime files are missing. Please reinstall.& pause& exit /b 1)
if not exist "dist\index.html" (echo Production files are missing. Please reinstall.& pause& exit /b 1)
start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "$url='http://127.0.0.1:3000/api/health'; for ($i=0; $i -lt 45; $i++) { try { $r=Invoke-RestMethod -Uri $url -TimeoutSec 1; if ($r.status -eq 'ok') { Start-Process 'http://127.0.0.1:3000'; exit } } catch {}; Start-Sleep -Seconds 1 }"
echo Starting SOLANKI ENTERPRISES Billing...
echo Keep this window open while using the billing application.
echo Press Ctrl+C in this window to stop the local server.
node.exe node_modules\tsx\dist\cli.mjs server.ts
echo.
echo Billing server stopped.
pause
'@
Set-Content -LiteralPath (Join-Path $app 'Launch-Solanki-Enterprises.bat') -Value $launcher -Encoding ASCII
Write-Host "Installer payload prepared at: $payload" -ForegroundColor Green
Write-Host "Bundled runtime: $node"
