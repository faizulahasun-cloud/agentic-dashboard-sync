import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from '../server/node_modules/ws/wrapper.mjs';
import * as Y from '../node_modules/yjs/dist/yjs.mjs';
import { Sync, conflictText } from '../src/core.js';

const PORT = 3111, URL_ = `http://127.0.0.1:${PORT}`;
const srv = spawn('node', ['server/server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT } , stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (n, ok) => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', n); };

function device(name, pass = 'correct horse battery staple') {
  const doc = new Y.Doc(); let st = {};
  const s = new Sync({ url: URL_, pass, device: name + '-device-id', doc, WS: WebSocket, onStatus: () => {},
    store: { get: () => st, set: (p) => Object.assign(st, p) } });
  return { doc, s, text: () => doc.getText('t').toString(), st: () => st };
}
const stats = async () => (await fetch(URL_ + '/stats')).json();

await sleep(800);
const A = device('alice'), B = device('bobby');
await A.s.start(); await B.s.start(); await sleep(1500);

A.doc.getText('t').insert(0, 'hello world');
await sleep(500);
check('live edit A -> B', B.text() === 'hello world');

B.s.stop(); // B goes offline
A.doc.getText('t').insert(5, ' brave'); A.doc.getText('t').insert(A.text().length, '!');
await sleep(500);
check('relay now holds undelivered edits for B', (await stats()).queuedMessages > 0);
await B.s.start(); await sleep(1500);
check('B catches up after being offline', B.text() === 'hello brave world!');
await sleep(500);
check('relay holds nothing once everyone has it', (await stats()).queuedMessages === 0);

A.s.stop(); B.s.stop(); // both offline, both edit different spots
A.doc.getText('t').insert(0, 'A: '); B.doc.getText('t').insert(B.text().length, ' (B)');
await A.s.start(); await B.s.start(); await sleep(2000);
check('offline edits on both sides merge', A.text() === B.text() && A.text() === 'A: hello brave world! (B)');

const C = device('carol', 'a different passphrase'); await C.s.start(); await sleep(1000);
check('different passphrase never sees the notes', C.text() === '');
check('conflict markers keep both versions', (() => { const x = conflictText('mine', 'theirs', 'iPhone'); return x.includes('<<<<<<< iPhone') && x.includes('mine') && x.includes('=======') && x.includes('theirs') && x.includes('>>>>>>> other device'); })());
[A, B, C].forEach((d) => d.s.stop()); srv.kill();
process.exit(results.every(Boolean) ? 0 : 1);
