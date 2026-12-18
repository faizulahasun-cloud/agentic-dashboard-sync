# Self-hosted Vault Sync relay + administrator dashboard.
# Requires Node.js 20+, PostgreSQL, DATABASE_URL, and ADMIN_SETUP_CODE (32+ chars).
$ErrorActionPreference = 'Stop'
if (-not $env:DATABASE_URL) { throw 'Set DATABASE_URL to a PostgreSQL connection string before running this installer.' }
if (-not $env:ADMIN_SETUP_CODE -or $env:ADMIN_SETUP_CODE.Length -lt 32) { throw 'Set ADMIN_SETUP_CODE to a random one-time code of at least 32 characters.' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js 20 or newer is required: https://nodejs.org' }
if ([int](node -p 'process.versions.node.split(".")[0]') -lt 20) { throw 'Node.js 20 or newer is required.' }
$repo = 'faizulahasun-cloud/agentic-dashboard-sync'
$branch = if ($env:AGENTIC_DASHBOARD_SYNC_BRANCH) { $env:AGENTIC_DASHBOARD_SYNC_BRANCH } else { 'master' }
$dir = if ($env:AGENTIC_DASHBOARD_SYNC_DIR) { $env:AGENTIC_DASHBOARD_SYNC_DIR } else { Join-Path $HOME 'agentic-dashboard-sync-relay' }
$raw = "https://raw.githubusercontent.com/$repo/$branch"
New-Item -ItemType Directory -Force (Join-Path $dir 'server') | Out-Null
Set-Location $dir
Invoke-WebRequest -UseBasicParsing "$raw/server/server.js" -OutFile 'server/server.js'
Invoke-WebRequest -UseBasicParsing "$raw/server/index.html" -OutFile 'server/index.html'
Invoke-WebRequest -UseBasicParsing "$raw/server/package.json" -OutFile 'server/package.json'
Invoke-WebRequest -UseBasicParsing "$raw/server/package-lock.json" -OutFile 'server/package-lock.json'
Invoke-WebRequest -UseBasicParsing "$raw/main.js" -OutFile 'main.js'
Invoke-WebRequest -UseBasicParsing "$raw/manifest.json" -OutFile 'manifest.json'
Set-Location (Join-Path $dir 'server')
npm.cmd ci --omit=dev --silent
if (Test-Path relay.pid) { Stop-Process -Id ([int](Get-Content relay.pid)) -ErrorAction SilentlyContinue; Remove-Item relay.pid -ErrorAction SilentlyContinue; Start-Sleep 1 }
if (-not $env:PORT) { $env:PORT = '3000' }
$p = Start-Process node -ArgumentList 'server.js' -WorkingDirectory (Get-Location) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path (Get-Location) 'relay.log') -RedirectStandardError (Join-Path (Get-Location) 'relay.err')
$p.Id | Set-Content relay.pid
Start-Sleep 2
try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$env:PORT/healthz" | Out-Null }
catch { throw "Service did not start. Check $(Join-Path (Get-Location) 'relay.err')" }
"Vault Sync relay and admin dashboard are running on port $env:PORT."
'Open the HTTPS app URL to claim the first administrator account.'
"Stop with: Stop-Process -Id $($p.Id)"
