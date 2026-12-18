# Agentic Dashboard Sync

Live, end-to-end encrypted sync between Obsidian vaults through a relay you host.

- Edits are encrypted on the device before transmission. The relay does not receive note text, file names, or the vault passphrase.
- A single Node.js application serves both the human administrator dashboard and the WebSocket relay.
- An administrator can sign in, reveal or copy the active relay token, and rotate it.
- PostgreSQL stores administrator accounts, hashed sessions, and the active relay token. Queued encrypted sync messages are held in relay-process memory only.

## Ample deployment (recommended)

Deploy this repository as **one Node.js application** and provision **one separate PostgreSQL database**. The dashboard and relay are not separate applications.

Configure the application to deploy from this repository's root directory. The server serves the administrator dashboard at `/`, the WebSocket endpoint at `/ws`, and the Obsidian plugin files from the repository root.

### Runtime and commands

- Node.js 20 or newer.
- Install command: `npm ci`.
- Start command: `npm start`.
- The root `postinstall` script installs the server's production dependencies. Do not configure a second install command for `server/`.
- Attach a PostgreSQL database and provide its connection string as `DATABASE_URL`.
- Let the hosting platform provide `PORT`; the server listens on that port (or port 3000 when running locally).

### Required environment variables

Set these in the hosting platform's secret/environment settings. **Do not commit their values to GitHub or put them in source files.**

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. Required. |
| `ADMIN_SETUP_CODE` | One-time first-administrator claim code. Required; use a cryptographically random value of at least 32 characters. |

Generate a setup code securely rather than inventing a memorable password. For example, on a machine with OpenSSL:

```sh
openssl rand -base64 36
```

Copy the generated value directly into the platform's secret setting. Do not publish it in deployment logs or commit it.

### Optional environment variables

| Variable | Default | Purpose |
|---|---:|---|
| `PORT` | Platform-provided or 3000 | HTTP and WebSocket listener port. |
| `SERVER_TOKEN` | Generated automatically | Optional initial relay token. If omitted, the server generates a cryptographically random token during first database initialization. |
| `MAX_QUEUE_MB` | 200 | Maximum in-memory queued-message size per relay process. |
| `TTL_DAYS` | 30 | Maximum age of queued messages and inactive device records. |

The server creates its PostgreSQL tables automatically at startup. It does not create an administrator account automatically.

### First administrator setup

1. Deploy the application with `DATABASE_URL` and `ADMIN_SETUP_CODE` configured.
2. Open the application's root URL over HTTPS.
3. While no administrator account exists, the dashboard displays the one-time administrator claim form.
4. Enter the setup code and choose an administrator User ID and password. The User ID must be 3–64 characters using lowercase letters, numbers, dots, underscores, or hyphens. The password must be at least 12 characters.
5. After the first account is claimed, the setup form is permanently disabled for that database.

Keep the PostgreSQL database when redeploying. Deleting or replacing it removes the administrator account and stored relay token and causes first-time setup to run again.

### Administrator login and relay-token management

After signing in, the dashboard lets the administrator reveal or copy the active relay token and rotate it.

Rotation generates a new random token and closes existing WebSocket connections. Update the relay token in **every** Obsidian vault after rotation; devices still using the previous token cannot reconnect.

The dashboard and relay share the same application origin. The admin API rejects cross-origin state-changing requests. The administrator session cookie is HttpOnly, Secure, and SameSite=Strict. Passwords and session tokens are stored as hashes.

## Obsidian plugin setup

Install the plugin in each vault using BRAT or by copying the repository's root `main.js` and `manifest.json` into:

```text
<vault>/.obsidian/plugins/agentic-dashboard-sync/
```

Enable **Agentic Dashboard Sync**. In the plugin settings, enter:

- **Relay URL:** the application's base URL. The plugin connects to its `/ws` WebSocket endpoint.
- **Server token:** the active token shown in the administrator dashboard.
- **Vault passphrase:** create a strong passphrase for the first vault and use the exact same passphrase in every vault that should sync with it.

The relay token and vault passphrase are different secrets. The relay token authenticates devices to the server; the vault passphrase encrypts and decrypts vault data. Both vaults must use the same relay URL, relay token, and vault passphrase.

## Local development

Requires Node.js 20 or newer and a PostgreSQL database. Set `DATABASE_URL` to a real PostgreSQL connection string before starting the server, and set an `ADMIN_SETUP_CODE` of at least 32 characters.

### macOS / Linux (bash)

```sh
npm ci
# Rebuild the Obsidian plugin bundle when you have changed files under src/.
npm run build
export DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/DATABASE'
export ADMIN_SETUP_CODE="$(openssl rand -base64 36 | tr -d '\n')"
npm start
```

### Windows (PowerShell)

```powershell
npm ci
# Rebuild the Obsidian plugin bundle when you have changed files under src/.
npm run build
$env:DATABASE_URL = 'postgresql://USER:PASSWORD@HOST:5432/DATABASE'
$env:ADMIN_SETUP_CODE = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(36))
npm start
```

Replace the example database URL with your own local PostgreSQL connection string. Keep credentials in your local environment; do not paste them into chat or commit them.

Open the local server URL in a browser. Production deployments must serve the dashboard and WebSocket endpoint over HTTPS/WSS.

## Tests

Install dependencies from the repository root:

```sh
npm ci
node --check server/server.js
node test/plugin-logic.mjs
```

The root install runs the server's production dependency installation through its `postinstall` script.

The end-to-end relay test requires `DATABASE_URL` to point to a **disposable PostgreSQL test database**. The test creates a temporary schema, runs its checks in that schema, and drops the schema when complete. The database user must have permission to create and drop schemas.

With `DATABASE_URL` set in your environment, run:

```sh
node test/smoke.mjs
```

**Never run the end-to-end test against a production database.** If the test process is forcibly terminated before cleanup, remove its temporary `sync_test_*` schema from the disposable test database.

GitHub Actions runs the plugin and PostgreSQL-backed integration tests against an isolated PostgreSQL service. A failed test blocks the CI job and release workflow.

## Relay behavior and limitations

- The relay forwards encrypted messages and temporarily queues them in memory for offline devices.
- The relay is not a backup. A process restart, redeployment, or loss of the relay process can clear queued messages. Keep another synced device available and maintain independent backups of important vault data.
- Devices must use the same vault passphrase to decrypt the shared vault.
- The plugin only syncs file types on its allow list; dot folders such as `.obsidian` are excluded.
- The WebSocket protocol uses `/ws` with the existing room, device, epoch, sequence, token, message, and acknowledgement fields.

## Privacy and secret handling

The relay sees connection metadata and encrypted message payloads, not plaintext note contents or the vault passphrase. The administrator can view the relay token only after authenticated dashboard access.

Never commit production environment values, administrator setup codes, database URLs, or relay tokens to this repository. If a secret is exposed, rotate or replace it.

## License

MIT
