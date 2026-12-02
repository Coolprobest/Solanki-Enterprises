# SOLANKI ENTERPRISES - Windows setup
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

Write-Host "SOLANKI ENTERPRISES - Windows setup" -ForegroundColor Cyan
Write-Host "Checking Node.js and npm..."

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $nodeCommand -or -not $npmCommand) {
    throw "Node.js and npm were not found. Install Node.js 22.12 or newer (LTS recommended), then run this setup again."
}

$nodeVersion = (& node -p "process.versions.node").Trim()
$versionParts = $nodeVersion.Split('.')
$major = [int]$versionParts[0]
$minor = [int]$versionParts[1]
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 12)) {
    throw "Node.js 22.12 or newer is required by this application's Vite build. Detected: $nodeVersion"
}
Write-Host "Node.js $nodeVersion detected." -ForegroundColor Green

$lockFile = Join-Path $PSScriptRoot 'package-lock.json'
if (-not (Test-Path -LiteralPath $lockFile)) {
    throw "package-lock.json was not found. Please use the complete application release package."
}

Write-Host "Installing exact locked dependencies (including approved native build steps)..."
& npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE." }

Write-Host "Checking TypeScript..."
& npm.cmd run typecheck
if ($LASTEXITCODE -ne 0) { throw "TypeScript check failed with exit code $LASTEXITCODE." }

Write-Host "Building the production application..."
& npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Production build failed with exit code $LASTEXITCODE." }

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'data'))) {
    New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'data') | Out-Null
}
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'data\backups'))) {
    New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot 'data\backups') | Out-Null
}

$launcher = Join-Path $PSScriptRoot 'Launch-Solanki-Enterprises.bat'
if (-not (Test-Path -LiteralPath $launcher)) {
    throw "Launcher file not found: $launcher"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Solanki Enterprises Billing.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcher
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.Description = 'Start the local SOLANKI ENTERPRISES billing application'
$shortcut.Save()

Write-Host ""
Write-Host "Setup completed successfully." -ForegroundColor Green
Write-Host "Desktop shortcut created: $shortcutPath"
Write-Host "Database folder: $(Join-Path $PSScriptRoot 'data')"
Write-Host "Use the desktop shortcut to start billing. Keep the server window open while using it."
