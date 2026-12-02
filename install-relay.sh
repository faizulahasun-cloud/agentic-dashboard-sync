#!/usr/bin/env sh
# One-command installer for the Agentic Dashboard Sync relay (Linux, macOS, any Unix shell with Node.js 20+).
#   curl -fsSL https://raw.githubusercontent.com/faizulahasun-cloud/agentic-dashboard-sync/master/install-relay.sh | sh
# Optional environment variables: PORT (default 3000), SERVER_TOKEN, AGENTIC_DASHBOARD_SYNC_DIR (default ~/agentic-dashboard-sync-relay).
set -eu
REPO="faizulahasun-cloud/agentic-dashboard-sync"; BRANCH="${AGENTIC_DASHBOARD_SYNC_BRANCH:-master}"
DIR="${AGENTIC_DASHBOARD_SYNC_DIR:-$HOME/agentic-dashboard-sync-relay}"; PORT="${PORT:-3000}"
RAW="https://raw.githubusercontent.com/$REPO/$BRANCH/server"

command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org"; exit 1; }
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node.js 20 or newer is required."; exit 1; }

mkdir -p "$DIR"; cd "$DIR"
curl -fsSL "$RAW/server.js" -o server.js
curl -fsSL "$RAW/package.json" -o package.json
npm install --omit=dev --silent

if [ -f relay.pid ] && kill -0 "$(cat relay.pid)" 2>/dev/null; then kill "$(cat relay.pid)"; sleep 1; fi
PORT="$PORT" nohup node server.js > relay.log 2>&1 &
echo $! > relay.pid
sleep 2

if curl -fsS "http://127.0.0.1:$PORT/stats" >/dev/null 2>&1; then
  echo "Agentic Dashboard Sync relay is running on port $PORT (pid $(cat relay.pid)), installed in $DIR"
  echo "Next: put it behind HTTPS (for example a Caddy or nginx reverse proxy, or your host's HTTPS), then enter that URL in the plugin."
  echo "Stop it with: kill \$(cat $DIR/relay.pid)     Logs: $DIR/relay.log"
else
  echo "The relay did not start. See $DIR/relay.log"; exit 1
fi
