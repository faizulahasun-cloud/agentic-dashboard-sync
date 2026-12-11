// Logic test for the Obsidian-side code, with a stubbed "obsidian" module (no Obsidian needed).
import Module from 'node:module';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
// build the plugin source with yjs left external, so the test and the plugin share one copy of Yjs
const { build } = await import('esbuild'); // JS API, so this runs the same on Windows, macOS and Linux
await build({ entryPoints: [root + 'src/main.js'], bundle: true, format: 'cjs', platform: 'node', external: ['obsidian', 'yjs'], outfile: root + '.tmp/main.cjs', logLevel: 'error' });
const Y = require('yjs');
const notices = [];
const stub = { Plugin: class {}, PluginSettingTab: class {}, Setting: class {}, TFile: class {}, Platform: { isIosApp: true },
  Notice: class { constructor(m) { notices.push(m); } } };
const load = Module._load; Module._load = (r, ...a) => (r === 'obsidian' ? stub : load(r, ...a));
const m = { exports: {} };
new Function('module', 'exports', 'require', fs.readFileSync(new URL('../.tmp/main.cjs', import.meta.url), 'utf8'))(m, m.exports, require);
const P = (m.exports.default || m.exports).prototype;
const ok = []; const check = (n, v) => { ok.push(v); console.log(v ? 'PASS' : 'FAIL', n); };

const mk = (d) => ({ d: { allowExt: '.md .txt .pdf', skipFolders: '', onConflict: 'markers', deviceName: '', ...d }, skipped: P.skipped, deviceName: P.deviceName });
let p = mk({ skipFolders: 'Obsidian, Research' });
check('allow list: md, txt, pdf sync', !p.skipped('a.md') && !p.skipped('folder/b.txt') && !p.skipped('c.PDF'));
check('allow list: png, exe, canvas are not synced', p.skipped('c.png') && p.skipped('x.exe') && p.skipped('d.canvas'));
check('dot folders never sync', p.skipped('.obsidian/x.md') && p.skipped('a/.hidden/b.md'));
check('skipped folders (and their children) are not synced', p.skipped('Obsidian/readme.md') && p.skipped('Research/a/b.md') && !p.skipped('Researchers.md'));
p = mk({ allowExt: '.md .pdf .mp4' });
check('dotted list: .md .pdf .mp4 sync, others do not', !p.skipped('a.md') && !p.skipped('v/clip.MP4') && !p.skipped('b.pdf') && p.skipped('c.txt') && p.skipped('README'));
check('old comma form still works', !mk({ allowExt: 'md,pdf' }).skipped('a.md') && mk({ allowExt: 'md,pdf' }).skipped('a.png'));
check('empty allow list syncs every file type', !mk({ allowExt: '' }).skipped('pic.png'));

async function conflict(mode) {
  const doc = new Y.Doc(), files = doc.getMap('files'); files.set('Note.md', new Y.Text('their text\n'));
  const created = [];
  const self = { d: { onConflict: mode, deviceName: '' }, doc, files, last: new Map([['Note.md', 'my text\n']]), deviceName: P.deviceName, applyDiff: P.applyDiff, uniquePath: P.uniquePath,
    mkdirs: async () => {}, app: { vault: { create: async (n, c) => created.push([n, c]), adapter: { exists: async () => false } } } };
  await P.sameNameConflict.call(self, 'Note.md');
  return { text: files.get('Note.md').toString(), created };
}
let r = await conflict('markers');
check('same name, markers mode: both versions in one note', r.text.includes('my text') && r.text.includes('their text') && r.text.includes('<<<<<<< iPhone or iPad') && r.text.includes('=======') && r.text.includes('>>>>>>> other device') && r.created.length === 0);
r = await conflict('copy');
check('same name, copy mode: winner kept, mine saved as separate conflict note', r.text === 'their text\n' && r.created.length === 1 && /Note \(conflict iPhone or iPad \d{4}-\d{2}-\d{2}\)\.md/.test(r.created[0][0]) && r.created[0][1] === 'my text\n');
check('user is told what happened', notices.length === 2 && notices.every((n) => n.includes('Note.md')));

// conflict-copy hardening (0.1.3)
const base = (extra) => { const doc = new Y.Doc(), files = doc.getMap('files'); files.set('Note.md', new Y.Text('their text\n'));
  return { doc, files, self: { d: { onConflict: 'copy', deviceName: 'Mac/Work' }, doc, files, last: new Map([['Note.md', 'my text\n']]), deviceName: P.deviceName, applyDiff: P.applyDiff, uniquePath: P.uniquePath, mkdirs: async () => {}, ...extra } }; };
let made = []; let taken = new Set();
let t = base({ app: { vault: { create: async (n, c) => made.push(n), adapter: { exists: async (n) => taken.has(n) } } } });
taken.add(`Note (conflict Mac-Work ${new Date().toISOString().slice(0, 10)}).md`);
await P.sameNameConflict.call(t.self, 'Note.md');
check('conflict copy: device name is sanitised and a taken name gets a " 2" suffix', made.length === 1 && !made[0].includes('/') && / 2\.md$/.test(made[0]));

t = base({ app: { vault: { create: async () => { throw new Error('boom'); }, adapter: { exists: async () => false } } } });
await P.sameNameConflict.call(t.self, 'Note.md');
const fb = t.files.get('Note.md').toString();
check('conflict copy: if the copy cannot be created, both versions go into the note as markers', fb.includes('my text') && fb.includes('their text') && fb.includes('<<<<<<<'));

const file = new stub.TFile();
t = base({ last: new Map(), app: { vault: { getAbstractFileByPath: () => file, read: async () => 'unpushed local text\n', create: async () => {}, adapter: { exists: async () => false } } } });
t.self.d.onConflict = 'markers';
await P.sameNameConflict.call(t.self, 'Note.md');
check('a local file the document never saw is kept as a conflict, not overwritten', t.files.get('Note.md').toString().includes('unpushed local text'));

// delete must cancel a queued push, otherwise the deleted note is pushed back
let fired = false; const tm = new Map([['a.md', setTimeout(() => { fired = true; }, 60)]]);
const dd = new Y.Doc(), df = dd.getMap('files'); df.set('a.md', new Y.Text('x'));
P.localDelete.call({ timers: tm, known: new Set(['a.md']), last: new Map(), files: df, doc: dd }, 'a.md');
await new Promise((r) => setTimeout(r, 120));
check('local delete cancels the queued push', !fired && !tm.has('a.md') && !df.has('a.md'));
fired = false; const tm2 = new Map([['b.md', setTimeout(() => { fired = true; }, 60)]]);
await P.remoteDelete.call({ timers: tm2, known: new Set(['b.md']), last: new Map(), skipped: () => false, app: { vault: { getAbstractFileByPath: () => null } } }, 'b.md');
await new Promise((r) => setTimeout(r, 120));
check('remote delete cancels the queued push', !fired && !tm2.has('b.md'));
process.exit(ok.every(Boolean) ? 0 : 1);
