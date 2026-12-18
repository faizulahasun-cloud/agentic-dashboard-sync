import { Plugin, PluginSettingTab, Setting, Notice, TFile, Platform } from 'obsidian';
import * as Y from 'yjs';
import { Sync, b64, conflictText, deriveKeys, conflictName } from './core.js';

const DEF = {
  url: '', token: '', pass: '', device: '', deviceName: '', maxMB: 10,
  allowExt: '.md .txt .pdf', // only these file types sync, written as .extension separated by spaces; empty = every type
  skipFolders: '', onConflict: 'markers', epoch: '', since: 0, sentSv: '', room: '', known: [],
};
const TEXT = /\.(md|txt)$/i; // merged character by character; everything else is "newest wins"
const hidden = (p) => p.split('/').some((s) => s.startsWith('.')); // never touch .obsidian or other dot folders
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const list = (x) => (x || '').split(',').map((v) => v.trim()).filter(Boolean);
// Normalize dotted, wildcard, comma, semicolon, or whitespace-separated extension lists.
const exts = (x) => (x || '').toLowerCase().split(/[\s,;]+/).map((v) => v.replace(/^\*/, '')).filter(Boolean).map((v) => (v.startsWith('.') ? v : '.' + v));
const extOf = (p) => { const m = /\.[^./]+$/.exec(p); return m ? m[0].toLowerCase() : ''; };

export default class AgenticDashboardSync extends Plugin {
  async onload() {
    this.d = Object.assign({}, DEF, await this.loadData());
    if (!this.d.device) this.d.device = crypto.randomUUID();
    this.known = new Set(this.d.known); this.last = new Map(); this.timers = new Map();
    this.bar = this.addStatusBarItem();
    this.addSettingTab(new Tab(this.app, this));
    this.addCommand({ id: 'reconnect', name: 'Reconnect and resync', callback: () => this.restart() });
    this.app.workspace.onLayoutReady(() => this.restart());
  }
  onunload() { this.teardown(); }
  status(s) { this.bar.setText('Agentic Dashboard Sync: ' + s); }
  get statePath() { return this.manifest.dir + '/state.bin'; }
  deviceName() {
    if (this.d.deviceName) return this.d.deviceName;
    return Platform.isIosApp ? 'iPhone or iPad' : Platform.isAndroidApp ? 'Android' : Platform.isMacOS ? 'Mac' : Platform.isWin ? 'Windows PC' : 'Linux';
  }
  saveSoon() { clearTimeout(this.st); this.st = setTimeout(() => this.flush(), 2000); }
  async flush() {
    this.d.known = [...this.known]; await this.saveData(this.d);
    if (this.doc) await this.app.vault.adapter.writeBinary(this.statePath, Y.encodeStateAsUpdate(this.doc).slice().buffer);
  }
  teardown() {
    for (const t of this.timers.values()) clearTimeout(t); this.timers.clear();
    if (this.sync) this.sync.stop();
    this.sync = null; this.unobserve && this.unobserve(); this.unobserve = null;
    for (const r of this.refs || []) this.app.vault.offref(r);
    this.refs = [];
  }

  async restart() {
    this.teardown();
    if (!this.d.url || !this.d.pass) return this.status('not set up (open settings)');
    const vault = this.app.vault;
    this.doc = new Y.Doc(); this.files = this.doc.getMap('files');
    try { if (await vault.adapter.exists(this.statePath)) Y.applyUpdate(this.doc, new Uint8Array(await vault.adapter.readBinary(this.statePath)), 'remote'); } catch (e) { console.warn('state not loaded', e); }
    // A different passphrase is a different room and a different key, so the old cursor and snapshot vector mean nothing.
    const keys = await deriveKeys(this.d.pass);
    if (!this.d.room) this.d.room = keys.room; // first run, or first run after updating: record it, keep the existing cursor
    else if (keys.room !== this.d.room) {
      this.d.room = keys.room; this.d.epoch = ''; this.d.since = 0; this.d.sentSv = '';
      new Notice('Agentic Dashboard Sync: passphrase changed. Every other vault must be set to the same passphrase, or it will no longer see this one.', 12000);
    }
    this.failed = 0;
    // Observe vault and Yjs changes before asynchronous disk reconciliation. This closes
    // the listener gap where edits during a large vault scan could otherwise be missed.
    this.doc.on('update', () => this.saveSoon());
    const obs = (events, tr) => { if (tr.origin !== 'local') this.onRemote(events); };
    this.files.observeDeep(obs); this.unobserve = () => this.files.unobserveDeep(obs);
    const q = (f) => f instanceof TFile && !this.skipped(f.path) && this.queue(f);
    this.refs = [
      vault.on('create', q), vault.on('modify', q),
      vault.on('delete', (f) => { if (f instanceof TFile && !this.skipped(f.path)) this.localDelete(f.path); }),
      vault.on('rename', (f, old) => { if (f instanceof TFile) { if (!this.skipped(old)) this.localDelete(old); q(f); } }),
    ];
    await this.reconcile(); this.saveSoon();
    if (this.failed) new Notice(`Agentic Dashboard Sync: ${this.failed} file(s) could not be synced (for example names Windows cannot create). The rest is syncing. Details are in the developer console.`, 10000);
    this.sync = new Sync({
      url: this.d.url, token: this.d.token, pass: this.d.pass, keys, device: this.d.device, doc: this.doc,
      onStatus: (s) => this.status(s),
      store: { get: () => this.d, set: (p) => { Object.assign(this.d, p); this.saveSoon(); } },
    });
    this.sync.start();
  }

  // Bring the saved document and the files on disk in line at startup (covers offline edits and deletes).
  async reconcile() {
    const seen = new Set();
    for (const f of this.app.vault.getFiles()) if (!this.skipped(f.path)) { seen.add(f.path); await this.safe(() => this.pushLocal(f), f.path); }
    const gone = [];
    for (const p of this.known) if (!seen.has(p) && !this.skipped(p) && this.files.has(p) && !(await this.app.vault.adapter.exists(p))) gone.push(p);
    if (gone.length) this.doc.transact(() => gone.forEach((p) => this.files.delete(p)), 'local'); // really deleted here while we were away
    this.known = new Set(seen);
    for (const p of [...this.files.keys()]) await this.safe(() => this.pullRemote(p), p);
  }

  async safe(fn, label) { // one bad file must never stop the others
    try { await fn(); } catch (e) { this.failed = (this.failed || 0) + 1; console.warn('Agentic Dashboard Sync: could not sync', label, e); }
  }
  skipped(p) { // dot folders, folders you list, and file types outside the allow list are never synced
    if (hidden(p)) return true;
    if (list(this.d.skipFolders).some((f) => { f = f.replace(/^\/|\/$/g, ''); return p === f || p.startsWith(f + '/'); })) return true;
    const allow = exts(this.d.allowExt);
    return allow.length > 0 && !allow.includes(extOf(p));
  }
  queue(f) {
    clearTimeout(this.timers.get(f.path));
    this.timers.set(f.path, setTimeout(() => {
      this.timers.delete(f.path);
      this.safe(() => this.pushLocal(f), f.path); // a timer body cannot await, so errors must go through safe()
    }, 400));
  }
  localDelete(path) {
    clearTimeout(this.timers.get(path)); this.timers.delete(path); // a queued push must not outlive the file
    this.known.delete(path); this.last.delete(path);
    if (this.files.has(path)) this.doc.transact(() => this.files.delete(path), 'local');
  }
  async pushLocal(f) {
    const vault = this.app.vault; this.known.add(f.path);
    if (TEXT.test(f.path)) {
      const s = await vault.read(f), t = this.files.get(f.path);
      if (!(t instanceof Y.Text)) this.doc.transact(() => this.files.set(f.path, new Y.Text(s)), 'local');
      else if (t.toString() !== s) this.applyDiff(t, t.toString(), s);
      this.last.set(f.path, s);
    } else {
      if (f.stat.size > this.d.maxMB * 1048576) return new Notice(`Agentic Dashboard Sync: ${f.path} is over ${this.d.maxMB} MB, not synced`);
      const u = new Uint8Array(await vault.readBinary(f)), cur = this.files.get(f.path);
      if (!(cur instanceof Uint8Array) || !same(cur, u)) this.doc.transact(() => this.files.set(f.path, u), 'local');
    }
  }
  applyDiff(t, a, s) { // turn "a" into "s" with one small edit, so concurrent edits elsewhere still merge
    let i = 0, j = 0; const m = Math.min(a.length, s.length);
    while (i < m && a[i] === s[i]) i++;
    while (j < m - i && a[a.length - 1 - j] === s[s.length - 1 - j]) j++;
    this.doc.transact(() => { if (a.length - i - j > 0) t.delete(i, a.length - i - j); if (s.length - i - j > 0) t.insert(i, s.slice(i, s.length - j)); }, 'local');
  }

  async onRemote(events) {
    const todo = new Set();
    for (const ev of events) {
      if (ev.target === this.files) {
        for (const [key, c] of ev.changes.keys) {
          if (c.action === 'delete') await this.safe(() => this.remoteDelete(key), key);
          else { if (c.action === 'update') await this.safe(() => this.sameNameConflict(key), key); todo.add(key); }
        }
      } else if (ev.path.length) todo.add(ev.path[0]);
    }
    for (const p of todo) await this.safe(() => this.pullRemote(p), p);
  }
  async uniquePath(path) { // " 2", " 3", ... until free, so a second conflict on the same day cannot collide
    const i = path.lastIndexOf('.'), at = i > 0 ? i : path.length;
    const base = path.slice(0, at), ext = path.slice(at);
    let n = 2, out = path;
    while (await this.app.vault.adapter.exists(out)) out = `${base} ${n++}${ext}`;
    return out;
  }
  // The same new file was created on two devices with different text. Nothing is thrown away:
  // by default both versions go into the one note between conflict markers (like git), or into a separate "conflict" note.
  async sameNameConflict(path) {
    const v = this.files.get(path);
    if (!(v instanceof Y.Text)) return;
    let mine = this.last.get(path);
    if (mine === undefined) { // a local file the document has never seen: created while disabled, or its push failed
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof TFile)) return;
      try { mine = await this.app.vault.read(f); } catch { return; }
    }
    const theirs = v.toString(); if (theirs === mine) return;
    if (this.d.onConflict === 'copy') {
      const name = await this.uniquePath(conflictName(path, this.deviceName()));
      try {
        await this.mkdirs(name);
        await this.app.vault.create(name, mine);
        new Notice(`Agentic Dashboard Sync: "${path}" exists on two devices with different text. Your version was saved as "${name}".`, 12000);
        return;
      } catch (e) {
        console.warn('Agentic Dashboard Sync: conflict copy failed, falling back to markers', name, e); // never lose text
      }
    }
    const cur = v.toString(); if (cur === mine) return;
    this.applyDiff(v, cur, conflictText(mine, cur, this.deviceName()));
    new Notice(`Agentic Dashboard Sync: "${path}" exists on two devices with different text. Both versions are in the note between <<<<<<< and >>>>>>> lines. Keep what you want and delete the marker lines.`, 12000);
  }
  async remoteDelete(path) {
    if (this.skipped(path)) return;
    const f = this.app.vault.getAbstractFileByPath(path);
    clearTimeout(this.timers.get(path)); this.timers.delete(path); // the delete is newer than any queued local push
    this.known.delete(path); this.last.delete(path);
    if (f instanceof TFile) await this.app.vault.trash(f, true);
  }
  async mkdirs(path) {
    const parts = path.split('/').slice(0, -1); let cur = '';
    for (const s of parts) { cur = cur ? cur + '/' + s : s; if (!(await this.app.vault.adapter.exists(cur))) await this.app.vault.createFolder(cur); }
  }
  async pullRemote(path) {
    const vault = this.app.vault, v = this.files.get(path), f = vault.getAbstractFileByPath(path);
    if (v === undefined || this.skipped(path)) return;
    if (this.timers.has(path) && f instanceof TFile) { clearTimeout(this.timers.get(path)); this.timers.delete(path); await this.pushLocal(f); } // keep unsent typing
    if (v instanceof Y.Text) {
      const s = v.toString();
      if (f instanceof TFile) { if ((await vault.read(f)) !== s) await vault.process(f, () => s); }
      else { await this.mkdirs(path); await vault.create(path, s); }
      this.last.set(path, s);
    } else if (v instanceof Uint8Array) {
      if (f instanceof TFile) { if (!same(new Uint8Array(await vault.readBinary(f)), v)) await vault.modifyBinary(f, v.slice().buffer); }
      else { await this.mkdirs(path); await vault.createBinary(path, v.slice().buffer); }
    }
    this.known.add(path);
  }
}

class Tab extends PluginSettingTab {
  constructor(app, p) { super(app, p); this.p = p; }
  display() {
    const c = this.containerEl, p = this.p, d = p.d; c.empty();
    const save = async () => { await p.saveData(d); };
    c.createEl('p', { text: 'Your notes are encrypted on this device before they leave it. The relay server only passes the encrypted edits along. Use the same server and passphrase in every vault you want to sync.' });
    new Setting(c).setName('Relay server URL').setDesc('For example https://your-relay.example.com').addText((t) => t.setValue(d.url).onChange(async (v) => { d.url = v.trim(); await save(); }));
    new Setting(c).setName('Server token').setDesc('Only if you set SERVER_TOKEN on your relay.').addText((t) => { t.inputEl.type = 'password'; t.setValue(d.token).onChange(async (v) => { d.token = v.trim(); await save(); }); });
    new Setting(c).setName('Passphrase').setDesc('Identical in every vault. It cannot be recovered, so store it safely. Use a long one.')
      .addText((t) => { t.setValue(d.pass).onChange(async (v) => { d.pass = v; await save(); }); })
      .addButton((b) => b.setButtonText('Generate').onClick(async () => { d.pass = b64(crypto.getRandomValues(new Uint8Array(24))); await save(); this.display(); new Notice('Passphrase generated. Copy it from the box and paste it into your other vaults.', 8000); }));
    new Setting(c).setName('File types to sync').setDesc('Write each type with its dot, separated by spaces, for example: .md .pdf .mp4. Only these are synced. Leave empty to sync every type.').addText((t) => t.setPlaceholder('.md .txt .pdf').setValue(exts(d.allowExt).join(' ')).onChange(async (v) => { d.allowExt = exts(v).join(' '); await save(); }));
    new Setting(c).setName('Folders to skip').setDesc('Comma separated, for example: Archive, Big downloads').addText((t) => t.setValue(d.skipFolders).onChange(async (v) => { d.skipFolders = v; await save(); }));
    new Setting(c).setName('Largest non-text file to sync (MB)').setDesc('Applies to PDFs and other files that are not plain text.').addText((t) => t.setValue(String(d.maxMB)).onChange(async (v) => { d.maxMB = Math.max(1, +v || 10); await save(); }));
    new Setting(c).setName('Same file name on two devices').setDesc('When a new file with the same name but different text is created on two devices.')
      .addDropdown((dd) => dd.addOption('markers', 'Keep both in one note, between conflict markers').addOption('copy', 'Save mine as a separate conflict note').setValue(d.onConflict).onChange(async (v) => { d.onConflict = v; await save(); }));
    new Setting(c).setName('Device name').setDesc('Shown in conflict markers. Leave empty to use ' + p.deviceName() + '.').addText((t) => t.setValue(d.deviceName).onChange(async (v) => { d.deviceName = v.trim(); await save(); }));
    new Setting(c).addButton((b) => b.setButtonText('Save and connect').setCta().onClick(() => p.restart()));
  }
}
