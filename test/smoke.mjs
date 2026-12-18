import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocket } from '../server/node_modules/ws/wrapper.mjs';
import * as Y from '../node_modules/yjs/dist/yjs.mjs';
import { Sync, conflictText, conflictName } from '../src/core.js';

const PORT = 3111, URL_ = `http://127.0.0.1:${PORT}`;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must point to a disposable test database.');
const requireServer = createRequire(new URL('../server/package.json', import.meta.url));
const { Client } = requireServer('pg');
const schema = 'sync_test_' + crypto.randomBytes(6).toString('hex');
const setupCode = crypto.randomBytes(32).toString('base64url');
const adminPassword = crypto.randomBytes(32).toString('base64url');
const adminUser = 'sync-test-admin';
const sharedPass = crypto.randomBytes(32).toString('base64url');
const differentPass = crypto.randomBytes(32).toString('base64url');
const reapPass = crypto.randomBytes(32).toString('base64url');
const sharedIdPass = crypto.randomBytes(32).toString('base64url');
const adminClient = new Client({ connectionString: process.env.DATABASE_URL });
await adminClient.connect();
await adminClient.query(`CREATE SCHEMA ${schema}`);
const testDb = new URL(process.env.DATABASE_URL);
testDb.searchParams.set('options', `-c search_path=${schema}`);
const serverEnv = { ...process.env, DATABASE_URL: testDb.toString(), ADMIN_SETUP_CODE: setupCode, SERVER_TOKEN: '', PORT };
let srv = spawn('node', ['server/server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: serverEnv, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (n, ok) => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', n); };

function device(name, pass, token) {
  const doc = new Y.Doc(); let st = {};
  const s = new Sync({ url: URL_, pass, token, device: name + '-device-id', doc, WS: WebSocket, onStatus: () => {},
    store: { get: () => st, set: (p) => Object.assign(st, p) } });
  return { doc, s, text: () => doc.getText('t').toString(), st: () => st };
}
const stats = async () => (await fetch(URL_ + '/stats')).json();

for (let i = 0; i < 100; i++) { try { if ((await fetch(URL_ + '/healthz')).ok) break; } catch {} await sleep(100); }
const origin = URL_;
const home = await fetch(URL_ + '/');
check('server serves the administrator dashboard at the app root', home.ok && (await home.text()).includes('Vault Sync'));
const pluginScript = await fetch(URL_ + '/plugin/main.js');
check('server serves the plugin bundle from the repository root', pluginScript.ok && (await pluginScript.text()).length > 1000);
const pluginManifest = await fetch(URL_ + '/plugin/manifest.json');
const manifestData = await pluginManifest.json();
check('server serves the plugin manifest from the repository root', pluginManifest.ok && manifestData.id === 'agentic-dashboard-sync');
const wrongOrigin = await fetch(URL_ + '/api/admin/claim', { method: 'POST', headers: { origin: 'https://untrusted.example', 'content-type': 'application/json' }, body: JSON.stringify({ setupCode, username: adminUser, password: adminPassword }) });
check('cross-origin administrator setup is rejected', wrongOrigin.status === 403);
const claim = await fetch(URL_ + '/api/admin/claim', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ setupCode, username: adminUser, password: adminPassword }) });
check('first administrator can claim the fresh install', claim.status === 201);
const claimCookie = (claim.headers.get('set-cookie') || '').split(';')[0];
const logout = await fetch(URL_ + '/api/admin/logout', { method: 'POST', headers: { origin, cookie: claimCookie, 'content-type': 'application/json' }, body: '{}' });
check('administrator can sign out before authenticating another session', logout.status === 200);
const denied = await fetch(URL_ + '/api/admin/token', { headers: { cookie: claimCookie } });
check('signed-out session cannot read the relay token', denied.status === 401);
const login = await fetch(URL_ + '/api/admin/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: adminUser, password: adminPassword }) });
check('administrator can sign in with the claimed account', login.status === 200);
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const tokenResponse = await fetch(URL_ + '/api/admin/token', { headers: { cookie } });
const initialToken = (await tokenResponse.json()).token;
check('server generates a non-empty random relay token on first boot', tokenResponse.ok && typeof initialToken === 'string' && initialToken.length >= 40);
const rotated = await fetch(URL_ + '/api/admin/token/rotate', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: '{}' });
const rotatedData = await rotated.json();
const relayToken = rotatedData.token;
check('administrator can rotate the relay token', rotated.status === 200 && relayToken && relayToken !== initialToken && relayToken.length >= 40);
const oldWsUrl = new URL('/ws', URL_.replace(/^http/, 'ws'));
oldWsUrl.searchParams.set('room', 'a'.repeat(64)); oldWsUrl.searchParams.set('device', 'old-device'); oldWsUrl.searchParams.set('token', initialToken);
const oldTokenClose = await new Promise(resolve => { const ws = new WebSocket(oldWsUrl); const timer = setTimeout(() => { ws.terminate(); resolve(-1); }, 3000); ws.on('close', code => { clearTimeout(timer); resolve(code); }); ws.on('error', () => { clearTimeout(timer); resolve(-1); }); });
check('old relay token is rejected after rotation', oldTokenClose === 4001);
const A = device('alice', sharedPass, relayToken), B = device('bobby', sharedPass, relayToken);
await A.s.start(); await B.s.start(); await sleep(1500);

A.doc.getText('t').insert(0, 'hello world');
await sleep(500);
check('live edit A -> B', B.text() === 'hello world');
check('sent state vector advances only after relay acknowledgement', !!A.st().sentSv && Buffer.from(A.st().sentSv, 'base64').equals(Buffer.from(Y.encodeStateVector(A.doc))));

B.s.stop(); // B goes offline
A.doc.getText('t').insert(5, ' brave'); A.doc.getText('t').insert(A.text().length, '!');
await sleep(500);
const queued = await stats();
check('relay queues offline edits within a global byte budget', queued.queuedMessages > 0 && queued.queuedBytes > 0 && queued.queuedBytes <= queued.queueLimitBytes);
await B.s.start(); await sleep(1500);
check('B catches up after being offline', B.text() === 'hello brave world!');
await sleep(500);
check('relay holds nothing once everyone has it', (await stats()).queuedMessages === 0);

A.s.stop(); B.s.stop(); // both offline, both edit different spots
A.doc.getText('t').insert(0, 'A: '); B.doc.getText('t').insert(B.text().length, ' (B)');
await A.s.start(); await B.s.start(); await sleep(2000);
check('offline edits on both sides merge', A.text() === B.text() && A.text() === 'A: hello brave world! (B)');
for (let i = 0; i < 80; i++) A.doc.getText('t').insert(A.text().length, String(i % 10));
await sleep(2500);
check('rapid concurrent local updates remain ordered and converge', A.text() === B.text());
check('acknowledged state vector includes all rapid updates', !!A.st().sentSv && Buffer.from(A.st().sentSv, 'base64').equals(Buffer.from(Y.encodeStateVector(A.doc))));
const preRestartText = A.text();
const oldServer = srv; oldServer.kill(); await new Promise((resolve) => oldServer.once('exit', resolve));
srv = spawn('node', ['server/server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: serverEnv, stdio: 'ignore' });
for (let i = 0; i < 100; i++) { try { if ((await fetch(URL_ + '/healthz')).ok) break; } catch {} await sleep(100); }
await sleep(4000);
check('clients re-seed the relay after a server restart', A.text() === preRestartText && B.text() === preRestartText);
check('both clients retain matching state vectors after relay recovery', A.text() === B.text());

const C = device('carol', differentPass, relayToken); await C.s.start(); await sleep(1000);
check('different passphrase never sees the notes', C.text() === '');
check('conflict markers keep both versions', (() => { const x = conflictText('mine', 'theirs', 'iPhone'); return x.includes('<<<<<<< iPhone') && x.includes('mine') && x.includes('=======') && x.includes('theirs') && x.includes('>>>>>>> other device'); })());
check('conflict copy name strips path separators', conflictName('notes/todo.md', 'Mac/Work', new Date('2026-12-11T00:00:00Z')) === 'notes/todo (conflict Mac-Work 2026-12-11).md');
check('conflict copy name keeps extensionless names intact', conflictName('Makefile', 'Linux', new Date('2026-12-11T00:00:00Z')) === 'Makefile (conflict Linux 2026-12-11)');

// --- regression: a reaped room must not break offline catch-up ---
// The room is reaped once its queue drains and every client disconnects, which is the normal end of a session.
const D = device('dave', reapPass, relayToken), E = device('erin', reapPass, relayToken); // own room, apart from A and B
await D.s.start(); await E.s.start(); await sleep(1200);
D.doc.getText('t').insert(0, 'seed'); await sleep(600);
D.s.stop(); E.s.stop(); await sleep(900); // queue empty + no connections -> room reaped
await D.s.start(); await sleep(400);
D.doc.getText('t').insert(0, 'while-away '); await sleep(700);
await E.s.start(); await sleep(2000);
check('offline device catches up after the room was reaped', E.text() === 'while-away seed');

// --- regression: two clients sharing one device id (a copied vault) ---
const F = device('frank', sharedIdPass, relayToken), G = device('frank', sharedIdPass, relayToken); // own room
await F.s.start(); await G.s.start(); await sleep(1500);
F.doc.getText('t').insert(0, 'from F'); await sleep(900);
check('clients sharing a device id both receive', G.text() === 'from F');

[A, B, C, D, E, F, G].forEach((d) => d.s.stop());
const finalLogout = await fetch(URL_ + '/api/admin/logout', { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: '{}' });
const finalDenied = await fetch(URL_ + '/api/admin/token', { headers: { cookie } });
check('logout invalidates the administrator session', finalLogout.status === 200 && finalDenied.status === 401);
srv.kill();
await new Promise((resolve) => srv.once('exit', resolve));
await adminClient.query(`DROP SCHEMA ${schema} CASCADE`); await adminClient.end();
process.exit(results.every(Boolean) ? 0 : 1);
