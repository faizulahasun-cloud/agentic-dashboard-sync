# Agentic Dashboard Sync

Live, end-to-end encrypted sync between Obsidian vaults through a relay you host.

- Edits are encrypted on the device before transmission. The relay does not receive note text, file names, or the vault passphrase.
- The Node.js service provides the WebSocket relay and a small human administrator dashboard.
- The administrator can sign in, view the active relay token, and rotate it.
- PostgreSQL stores administrator accounts, hashed sessions, and the active relay token. Encrypted sync messages are held in relay memory only.

## Ample deployment (recommended)

Deploy this repository as **one Node.js application**. Set the repository root as the app source so the server can serve the plugin files from the root directory.

**Runtime**
- Node.js 20 or newer.
- Install command: `npm ci` (the root postinstall installs the server runtime dependencies).\n- Start command: `npm start`.
- The platform must provide a PostgreSQL database and pass its connection string to the application.

**Required environment variables** — configure these in the hosting platform's secret/environment settings. Do not put their values in GitHub.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. Required. |
| `ADMIN_SETUP_CODE` | One-time first-administrator claim code. Required; use a randomly generated value of at least 32 characters. |

**Optional environment variables**

| Variable | Default | Purpose |
|---|---:|---|
| `PORT` | Platform-provided or 3000 | HTTP and WebSocket listener port. |
| `SERVER_TOKEN` | Generated automatically | Optional initial relay token. If omitted, the server generates a cryptographically random token on first database initialization. |
| `MAX_QUEUE_MB` | 200 | Maximum in-memory queue size per relay process. |
| `TTL_DAYS` | 30 | Maximum age of queued messages and inactive device records. |

The server creates its PostgreSQL tables automatically at startup. No administrator account is pre-created.

### First administrator setup

1. Deploy the app with both required environment variables configured.
2. Open the app's root URL.
3. The dashboard displays the one-time administrator claim form while no administrator exists.
4. Enter the setup code and choose an administrator User ID and password (at least 12 characters).
5. After the first account is claimed, the setup form is permanently disabled for that database. Keep the database; deleting it resets administrator setup and the generated token.

### Token management

After signing in, the dashboard lets the administrator reveal or copy the active relay token and rotate it. Rotation creates a new random token and closes existing WebSocket connections. Update the relay token in every Obsidian vault after rotation; devices using the previous token cannot reconnect.

The dashboard and relay share the same app origin. The admin API rejects cross-origin state-changing requests. The administrator session cookie is HttpOnly, Secure, and SameSite=Strict. Passwords and session tokens are stored as hashes.

## Obsidian plugin setup

Install the plugin in each vault using BRAT or by copying the repository's root `main.js` and `manifest.json` into:

`<vault>/.obsidian/plugins/agentic-dashboard-sync/`

Enable **Agentic Dashboard Sync**. In plugin settings, enter:
- Relay URL: the app URL (the plugin connects to its `/ws` WebSocket endpoint).
- Server token: the token shown in the administrator dashboard.
- Vault passphrase: generate one in the first vault and use the same passphrase in the other vaults.

The relay token and vault passphrase are different secrets. The relay token authenticates devices to the server; the vault passphrase encrypts and decrypts vault data.

## Local development

Requires Node.js 20+ and a PostgreSQL database.

```sh
npm ci
npm run build
export DATABASE_URL="$DATABASE_URL"  # Set this in your shell from your private PostgreSQL connection details.\nexport ADMIN_SETUP_CODE="$(openssl rand -base64 36 | tr -d '\\n')"\nnpm start
```

Open the local server URL in a browser. For local HTTP development, use localhost. Production deployments must serve the dashboard and WebSocket endpoint over HTTPS/WSS.

## Tests

```sh
npm ci
npm ci --prefix server
node --check server/server.js
node test/plugin-logic.mjs
```

The end-to-end relay test requires `DATABASE_URL` to point to a **disposable PostgreSQL test database**. It creates and removes its own temporary schema:

```sh
 DATABASE_URL="$DATABASE_URL" node test/smoke.mjs
```

GitHub Actions runs the plugin and PostgreSQL-backed integration tests against an isolated PostgreSQL service. A failed test blocks the CI job and release workflow.

## Relay behavior and limitations

- The relay forwards encrypted messages and temporarily queues them in memory for offline devices.
- The relay is not a backup. A process restart or redeployment can clear queued messages; keep another synced device available.
- Devices must use the same vault passphrase to decrypt the shared vault.
- The plugin only syncs file types on its allow list; dot folders such as `.obsidian` are excluded.
- The WebSocket protocol remains `/ws` with the existing room, device, epoch, sequence, token, message, and acknowledgement fields.

## Privacy

The relay sees connection metadata and encrypted message payloads, not plaintext note contents or the vault passphrase. The administrator token is intentionally visible only after authenticated dashboard access. Never commit production environment values, setup codes, database URLs, or relay tokens to this repository.

MIT license.
