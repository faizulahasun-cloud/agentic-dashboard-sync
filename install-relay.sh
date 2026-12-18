#!/usr/bin/env sh
# Self-hosted Vault Sync relay + administrator dashboard.
# Requires Node.js 20+, PostgreSQL, DATABASE_URL, and ADMIN_SETUP_CODE (32+ chars).
set -eu
REPO="faizulahasun-cloud/agentic-dashboard-sync"
BRANCH="${AGENTIC_DASHBOARD_SYNC_BRANCH:-master}"
DIR="${AGENTIC_DASHBOARD_SYNC_DIR:-$HOME/agentic-dashboard-sync-relay}"
PORT="${PORT:-3000}"
: "${DATABASE_URL:?Set DATABASE_URL to a PostgreSQL connection string}"
: "${ADMIN_SETUP_CODE:?Set ADMIN_SETUP_CODE to a random one-time code of at least 32 characters}"
[ "${#ADMIN_SETUP_CODE}" -ge 32 ] || { echo "ADMIN_SETUP_CODE must be at least 32 characters."; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org"; exit 1; }
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node.js 20 or newer is required."; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "curl is required."; exit 1; }
RAW="https://raw.githubusercontent.com/$REPO/$BRANCH"
mkdir -p "$DIR/server"; cd "$DIR"
curl -fsSL "$RAW/server/server.js" -o server/server.js
curl -fsSL "$RAW/server/index.html" -o server/index.html
curl -fsSL "$RAW/server/package.json" -o server/package.json
curl -fsSL "$RAW/server/package-lock.json" -o server/package-lock.json
curl -fsSL "$RAW/main.js" -o main.js
curl -fsSL "$RAW/manifest.json" -o manifest.json
cd server
npm ci --omit=dev --silent
if [ -f relay.pid ] && kill -0 "$(cat relay.pid)" 2>/dev/null; then kill "$(cat relay.pid)"; sleep 1; fi
PORT="$PORT" DATABASE_URL="$DATABASE_URL" ADMIN_SETUP_CODE="$ADMIN_SETUP_CODE" SERVER_TOKEN="${SERVER_TOKEN:-}" nohup node server.js > relay.log 2>&1 &
echo $! > relay.pid
sleep 2
if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
  echo "Vault Sync relay and admin dashboard are running on port $PORT."
  echo "Open the HTTPS app URL to claim the first administrator account."
  echo "Stop with: kill \$(cat $DIR/server/relay.pid)   Logs: $DIR/server/relay.log"
else
  echo "The service did not start. Check $DIR/server/relay.log"; exit 1
fi
