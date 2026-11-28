# Vault Sync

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
2. **Install the plugin** in each vault: copy `main.js` and `manifest.json` from `plugin/` into `<vault>/.obsidian/plugins/vault-sync/`, then enable **Vault Sync**.
3. **Configure** in the plugin settings: relay URL, optional server token, and one passphrase (use *Generate* in the first vault, paste it into the others).

## How it behaves

- Markdown and `.txt` files are merged character by character. Other files (images, PDFs, canvases) are synced whole, newest change wins, up to a size limit you set (default 10 MB).
- Dot folders such as `.obsidian` are never synced, so plugin settings stay per device.
- If two vaults create the same new file independently, one version wins and the other is saved next to it as `name (conflict ...)`.
- A device that was offline catches up when it reconnects, from the relay's short-lived queue or from another online device.

## Limits to know about

- Because the relay stores nothing, **keep at least one other device online (or the relay running) during the first sync** of a new vault. If the relay restarts, devices fill the gap from each other the next time two of them are online.
- Lose the passphrase and the data cannot be decrypted. Losing every device means losing the notes. The relay is not a backup.
- The passphrase is stored in the plugin's `data.json` in your vault folder, like any plugin setting.
- Security rests on a long passphrase. Short ones can be guessed offline by anyone who sees the traffic.

## Develop

`cd plugin && npm install && npm run build` builds `main.js`. `node test/smoke.mjs` runs an end-to-end test against a local relay.

MIT license.
