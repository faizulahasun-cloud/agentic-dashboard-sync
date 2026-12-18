# Agentic Dashboard Sync

Live, end-to-end encrypted synchronization between Obsidian vaults through a relay you host.

- The Obsidian plugin encrypts sync payloads before sending them to the relay.
- One Node.js application serves the administrator dashboard, WebSocket relay, health endpoint, and plugin download files.
- The administrator can claim the initial account, sign in, view/copy the relay token, and rotate it.
- PostgreSQL stores the administrator account, hashed login sessions, and active relay token.
- Offline-device messages are queued in relay-process memory. The relay queue is not durable storage or a backup.

## Ample deployment

Deploy this repository as **one Node.js application** from the repository root. Attach a PostgreSQL database and provide its connection string as `DATABASE_URL`. The dashboard and WebSocket relay run in the same application; do not deploy them as separate apps.

### Build and runtime configuration

The commands below match the scripts in the root `package.json` and `server/package.json`.

| Setting | Value |
|---|---|
| Repository | `faizulahasun-cloud/agentic-dashboard-sync` |
| Root / working directory | Repository root |
| Node.js | 20 or newer |
| Install command | `npm ci` |
| Build command | `npm run build` |
| Start command | `npm start` |

**How the package scripts work:**

1. Root `npm ci` installs the root dependencies using the committed root `package-lock.json`.
2. The root `postinstall` script automatically runs `npm ci --prefix server --omit=dev`. This installs the relay's production dependencies using `server/package-lock.json`.
3. Root `npm run build` bundles `src/main.js` with esbuild into the root `main.js` file served to Obsidian clients.
4. Root `npm start` runs `npm --prefix server start`, which executes `node server.js` from the `server/` directory.

Do not configure a second/manual server dependency-install step: the root `postinstall` already performs it. The server requires the root `main.js`, root `manifest.json`, and `server/index.html` files to be present in the deployed workspace.

The server listens on the platform-provided `PORT`, or port `3000` when run locally. It exposes:
- Administrator dashboard: `/`
- Health check: `/healthz`
- WebSocket relay: `/ws`
- Obsidian plugin bundle: `/plugin/main.js`
- Obsidian plugin manifest: `/plugin/manifest.json`

Use HTTPS for the public application URL so browser sessions and WebSocket connections use secure transport.

### Environment variables

Set secrets through the hosting platform's environment/secret settings. Never commit their values to GitHub, put them in source files, or print them in deployment logs.

| Variable | Required? | Behavior |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string. The server exits during startup if it is missing. |
| `ADMIN_SETUP_CODE` | Yes for first admin claim | One-time administrator claim code. The claim endpoint is disabled unless this value is at least 32 characters. |
| `PORT` | Usually platform-provided | HTTP/WebSocket listener port; defaults to `3000` locally. |
| `SERVER_TOKEN` | No | Optional initial relay token. If supplied, it must be at least 32 characters. If omitted, the server generates a random token when initializing the database. |
| `MAX_QUEUE_MB` | No | Global in-memory queue limit across all rooms; defaults to `32` MiB. |
| `MAX_MESSAGE_MB` | No | Maximum WebSocket message size in MiB; defaults to `16` MiB. |\n| `TTL_DAYS` | No | Retention period used for queued messages and inactive device state; defaults to `30` days. |

Generate a high-entropy setup code locally. For example, with OpenSSL:

```sh
openssl rand -base64 36
```

Put the generated value directly into the platform's secret setting. Do not paste it into GitHub issues, commits, or chat.

The server creates its required PostgreSQL tables at startup. It does not create an administrator account automatically.

### First administrator setup

1. Deploy with `DATABASE_URL` and an `ADMIN_SETUP_CODE` of at least 32 characters.
2. Open the application's root URL over HTTPS.
3. Before an administrator account exists, the dashboard presents the one-time claim form.
4. Enter the setup code and choose a User ID and password.
5. The User ID must be 3–64 characters and contain only lowercase letters, numbers, dots, underscores, or hyphens. The password must be 12–256 characters.
6. Once claimed, the database's administrator account prevents another initial claim.

Keep the same PostgreSQL database when redeploying if you want to retain the administrator account and relay token. Replacing the database removes those records and requires first-time administrator setup again.

### Administrator login and relay-token management

After signing in, the dashboard allows the administrator to reveal/copy the active relay token and rotate it.

Rotation generates a new random token in PostgreSQL and closes existing WebSocket connections. Update the relay token in **every** Obsidian vault after rotation; clients still using the previous token will be rejected.

The administrator session cookie is HttpOnly, Secure, and SameSite=Strict. Passwords are stored using scrypt hashes, and session tokens are stored as hashes. The admin API checks request origin for state-changing operations and limits repeated failed login attempts.

## Obsidian plugin setup

Install the plugin in each vault using BRAT or by placing the built `main.js` and `manifest.json` in:

```text
<vault>/.obsidian/plugins/agentic-dashboard-sync/
```

Enable **Agentic Dashboard Sync**. In plugin settings, configure:

- **Relay URL:** the application's base URL.
- **Server token:** the active token displayed by the administrator dashboard.
- **Vault passphrase:** use the same passphrase on every vault that should share the same encrypted sync room.

The relay token and vault passphrase are different secrets. The relay token authenticates a device to the server; the vault passphrase is used by the plugin for vault encryption. All participating vaults must use the same relay URL, server token, and vault passphrase.

The deployed plugin files are also available at `/plugin/main.js` and `/plugin/manifest.json`.

## Local development

Requirements: Node.js 20 or newer and a PostgreSQL database.

From the repository root:

### macOS / Linux (bash)

```sh
npm ci
npm run build
export DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/DATABASE'
export ADMIN_SETUP_CODE="$(openssl rand -base64 36 | tr -d '\n')"
npm start
```

### Windows (PowerShell)

```powershell
npm ci
npm run build
$env:DATABASE_URL = 'postgresql://USER:PASSWORD@HOST:5432/DATABASE'
$env:ADMIN_SETUP_CODE = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(36))
npm start
```

Replace the example database URL with your own PostgreSQL connection string. Keep credentials in your local environment; do not commit them.

## Tests

Run commands from the repository root.

```sh
npm ci
npm run build
node --check server/server.js
node test/plugin-logic.mjs
```

The root `npm ci` runs the root `postinstall` script, which installs the server's production dependencies. CI uses the same single installation path.

The relay integration test (`node test/smoke.mjs`) requires `DATABASE_URL` to point to a **disposable PostgreSQL test database**. The test creates and drops a temporary `sync_test_*` schema, so the database user must have permission to create and drop schemas.

**Never run the integration test against a production database.** If the test process is forcibly terminated before cleanup, inspect and remove any leftover `sync_test_*` schema from the disposable test database.

GitHub Actions runs plugin and PostgreSQL-backed integration tests against an isolated PostgreSQL service.

## Relay behavior and limitations

- The relay forwards encrypted messages and temporarily queues them in process memory for offline devices.
- Tracked updates are marked sent only after the relay acknowledges accepting them. The client resends unacknowledged Yjs state after reconnect; duplicate Yjs updates are safe to apply.
- The queue is not persisted to PostgreSQL. A relay restart, redeployment, or process loss discards queued messages; clients detect a new relay epoch and re-seed it from their local Yjs state when they reconnect. At least one participating device must retain the data.
- The relay is not a backup. Keep independent backups of important vault data.
- Queue capacity is a global byte budget controlled by `MAX_QUEUE_MB`; individual WebSocket messages are limited by `MAX_MESSAGE_MB`. Slow consumers are disconnected so they can resume from the relay queue. Retention is controlled by `TTL_DAYS`.
- The plugin syncs supported file types; Obsidian's `.obsidian` configuration folder is excluded.
- The relay forwards client updates; conflict handling and applying file changes are performed by the Obsidian clients. The relay limits active connections, rooms, devices per room, payload size, buffered sends, and the global offline queue to bound memory use.

## Privacy and secret handling

The relay receives encrypted sync payloads and connection metadata. It needs the relay token to authenticate clients but does not need the vault passphrase to forward encrypted payloads.

Never commit production environment values, administrator setup codes, database URLs, relay tokens, or private keys. If a secret is exposed, rotate or replace it.

## License

MIT
