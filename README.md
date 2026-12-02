# Agentic Dashboard Sync

Live sync between Obsidian vaults, through a relay **you** host. Free, open, no accounts, no limits.

- **Real time.** An edit in one vault appears in the others within a moment.
- **Automatic merging.** Edits to the same note from different devices combine (CRDT, via Yjs). Nothing is overwritten.
- **Encrypted on your devices.** Notes are encrypted with a key made from your passphrase before they leave the device. The relay never sees note text, file names, or the passphrase.
- **The relay keeps no files.** It holds encrypted edits in memory only until every device has received them, then drops them.
- **Works with two or more vaults,** on different devices or as separate vaults on the same device.

## Set up

1. **Host the relay** (`server/`). Any host that runs Node 20+ and supports WebSockets works:
   `cd server && npm install && npm start`. It listens on `PORT` (default 3000). Put it behind HTTPS.
   Optional environment variables: `SERVER_TOKEN` (stops strangers using your relay), `MAX_QUEUE_MB` (default 100), `TTL_DAYS` (default 30).
2. **Install the plugin** in each vault with [BRAT](#install-with-brat-easiest-works-on-iphone), or manually: download `main.js` and `manifest.json` from the [latest release](../../releases/latest) into `<vault>/.obsidian/plugins/agentic-dashboard-sync/` (use your vault's config folder if you changed it), then enable **Agentic Dashboard Sync**.
3. **Configure** in the plugin settings: relay URL, optional server token, and one passphrase (use *Generate* in the first vault, paste it into the others).

## Install the relay with one command

Needs Node.js 20 or newer. Linux or macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/faizulahasun-cloud/agentic-dashboard-sync/master/install-relay.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/faizulahasun-cloud/agentic-dashboard-sync/master/install-relay.ps1 | iex
```

This installs the relay into `~/agentic-dashboard-sync-relay` and starts it on port 3000 (set `PORT=8080` before the command to pick another port, or `SERVER_TOKEN=...` for an optional access token). Put it behind HTTPS, for example with a Caddy or nginx reverse proxy or your host's HTTPS, and enter that URL in the plugin. To keep it running after reboots, use your host's service manager, or Docker:

```sh
docker run -d --name agentic-dashboard-sync-relay --restart unless-stopped -p 3000:3000 node:22-alpine sh -c "mkdir -p /app && cd /app && echo '{\"type\":\"module\"}' > package.json && wget -qO server.js https://raw.githubusercontent.com/faizulahasun-cloud/agentic-dashboard-sync/master/server/server.js && npm install ws --silent && node server.js"
```

## Install with BRAT (easiest, works on iPhone)

1. In Obsidian, install the community plugin **Obsidian42 - BRAT** and enable it.
2. Open BRAT's settings, choose **Add beta plugin**, and paste `faizulahasun-cloud/agentic-dashboard-sync`.
3. Pick the latest version, then turn on **Agentic Dashboard Sync** under Community plugins.
4. Open Agentic Dashboard Sync's settings and enter your relay URL and passphrase (see *Set up*).

BRAT installs from the latest GitHub release. For each new version, publish a release whose tag matches `version` in `manifest.json` and attach `main.js` and `manifest.json` to it.

## How it behaves

- Only the file types on your allow list sync (default: `.md`, `.txt`, `.pdf`; change it in settings, or empty it to sync everything). Markdown and `.txt` files are merged character by character; PDFs and any other allowed files are synced whole, newest change wins, up to a size limit you set (default 10 MB). You can also skip whole folders.
- Dot folders such as `.obsidian` are never synced, so plugin settings stay per device.
- If two vaults create a file with the same name but different text, nothing is lost. By default both versions go into that one note between `<<<<<<<`, `=======` and `>>>>>>>` lines (like git), so there is no extra file; delete the lines you do not want. A setting switches this to a separate `(conflict ...)` note instead.
- A device that was offline catches up when it reconnects, from the relay's short-lived queue or from another online device.

## Privacy and network use

- The plugin connects only to the relay URL you enter, over a WebSocket. It has no accounts, ads, telemetry or payments.
- Notes and attachments are encrypted on your device with a key made from your passphrase before they leave it. The relay and anyone watching the network see only encrypted data and its size.
- The plugin reads and writes files only inside the vault it is installed in.
- Your passphrase and relay URL are stored in the plugin's `data.json` in that vault.

## Limits to know about

- Because the relay stores nothing, **keep at least one other device online (or the relay running) during the first sync** of a new vault. If the relay restarts, devices fill the gap from each other the next time two of them are online.
- Lose the passphrase and the data cannot be decrypted. Losing every device means losing the notes. The relay is not a backup.
- The passphrase is stored in the plugin's `data.json` in your vault folder, like any plugin setting.
- Security rests on a long passphrase. Short ones can be guessed offline by anyone who sees the traffic.

## Develop

`npm install && npm run build` builds `main.js` in the repository root. To run the end-to-end test against a local relay: `cd server && npm install && cd .. && node test/smoke.mjs`.

MIT license.
