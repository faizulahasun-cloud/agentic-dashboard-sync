# One-command installer for the Agentic Dashboard Sync relay on Windows (needs Node.js 20+).
#   irm https://raw.githubusercontent.com/faizulahasun-cloud/agentic-dashboard-sync/master/install-relay.ps1 | iex
# Optional environment variables: PORT (default 3000), SERVER_TOKEN, AGENTIC_DASHBOARD_SYNC_DIR (default ~\agentic-dashboard-sync-relay).
$ErrorActionPreference = 'Stop'
$repo = 'faizulahasun-cloud/agentic-dashboard-sync'
$branch = if ($env:AGENTIC_DASHBOARD_SYNC_BRANCH) { $env:AGENTIC_DASHBOARD_SYNC_BRANCH } else { 'master' }
$dir = if ($env:AGENTIC_DASHBOARD_SYNC_DIR) { $env:AGENTIC_DASHBOARD_SYNC_DIR } else { Join-Path $HOME 'agentic-dashboard-sync-relay' }
$port = if ($env:PORT) { $env:PORT } else { '3000' }
$raw = "https://raw.githubusercontent.com/$repo/$branch/server"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js 20 or newer is required: https://nodejs.org' }
New-Item -ItemType Directory -Force $dir | Out-Null
Set-Location $dir
Invoke-WebRequest -UseBasicParsing "$raw/server.js" -OutFile server.js
Invoke-WebRequest -UseBasicParsing "$raw/package.json" -OutFile package.json
npm.cmd install --omit=dev --silent

if (Test-Path relay.pid) { Stop-Process -Id ([int](Get-Content relay.pid)) -ErrorAction SilentlyContinue; Remove-Item relay.pid -ErrorAction SilentlyContinue; Start-Sleep 1 }
$env:PORT = $port
$p = Start-Process node -ArgumentList 'server.js' -WorkingDirectory $dir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dir 'relay.log') -RedirectStandardError (Join-Path $dir 'relay.err')
$p.Id | Set-Content relay.pid
Start-Sleep 2
try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/stats" | Out-Null }
catch { throw "The relay did not start. See $dir\relay.err" }
"Agentic Dashboard Sync relay is running on port $port (pid $($p.Id)), installed in $dir"
'Next: put it behind HTTPS, then enter that URL in the plugin.'
"Stop it with: Stop-Process -Id $($p.Id)"
