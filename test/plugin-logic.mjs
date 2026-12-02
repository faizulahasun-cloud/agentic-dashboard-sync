// Logic test for the Obsidian-side code, with a stubbed "obsidian" module (no Obsidian needed).
import Module from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
// build the plugin source with yjs left external, so the test and the plugin share one copy of Yjs
execFileSync(process.execPath, [root + 'node_modules/esbuild/bin/esbuild', 'src/main.js', '--bundle', '--format=cjs', '--platform=node', '--external:obsidian', '--external:yjs', '--outfile=.tmp/main.cjs', '--log-level=error'], { cwd: root });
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
  const self = { d: { onConflict: mode, deviceName: '' }, doc, files, last: new Map([['Note.md', 'my text\n']]), deviceName: P.deviceName, applyDiff: P.applyDiff,
    mkdirs: async () => {}, app: { vault: { create: async (n, c) => created.push([n, c]) } } };
  await P.sameNameConflict.call(self, 'Note.md');
  return { text: files.get('Note.md').toString(), created };
}
let r = await conflict('markers');
check('same name, markers mode: both versions in one note', r.text.includes('my text') && r.text.includes('their text') && r.text.includes('<<<<<<< iPhone or iPad') && r.text.includes('=======') && r.text.includes('>>>>>>> other device') && r.created.length === 0);
r = await conflict('copy');
check('same name, copy mode: winner kept, mine saved as separate conflict note', r.text === 'their text\n' && r.created.length === 1 && /Note \(conflict iPhone or iPad \d{4}-\d{2}-\d{2}\)\.md/.test(r.created[0][0]) && r.created[0][1] === 'my text\n');
check('user is told what happened', notices.length === 2 && notices.every((n) => n.includes('Note.md')));
process.exit(ok.every(Boolean) ? 0 : 1);
