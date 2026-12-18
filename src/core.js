import * as Y from 'yjs';

const enc = new TextEncoder();
export const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (u) => [...u].map((x) => x.toString(16).padStart(2, '0')).join('');

// One passphrase gives an encryption key AND an unguessable room id. The server learns neither the passphrase nor the key.
export async function deriveKeys(pass) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('agentic-dashboard-sync-v1'), iterations: 200000 }, base, 512));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, room: hex(bits.slice(32)) };
}
async function seal(key, u) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, u));
  const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return b64(o);
}
async function open(key, s) {
  const u = unb64(s);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12)));
}

// Message types (inside the encrypted payload): 0 = update, 1 = "send me what I lack" (expects a reply), 2 = same, no reply.
export class Sync {
  // o: { url, token, pass, keys?, device, doc, store:{get,set}, onStatus, WS? }
  constructor(o) { this.o = o; this.retry = 0; this.stopped = true; this.sendId = 0; this.pending = new Map(); this.sendChain = Promise.resolve(); }
  async start() {
    this.k = this.o.keys || await deriveKeys(this.o.pass); this.stopped = false;
    this.onUpdate = (u, origin) => { if (origin !== 'remote') this.send(0, u, false, true); };
    this.o.doc.on('update', this.onUpdate);
    this.connect();
  }
  stop() { this.stopped = true; this.o.doc.off('update', this.onUpdate); clearTimeout(this.rt); if (this.ws) { this.ws.onclose = null; this.ws.close(); } this.o.onStatus('stopped'); }
  connect() {
    const st = this.o.store.get(), u = new URL(this.o.url.replace(/^http/, 'ws'));
    u.pathname = '/ws';
    for (const [k, v] of Object.entries({ room: this.k.room, device: this.o.device, epoch: st.epoch || '', since: st.since || 0, token: this.o.token || '' })) u.searchParams.set(k, v);
    const ws = (this.ws = new (this.o.WS || WebSocket)(u.toString()));
    ws.onopen = () => { this.retry = 0; this.o.onStatus('live'); };
    ws.onmessage = async (ev) => {
      const m = JSON.parse(ev.data);
      if (m.t === 'hi') {
        const st2 = this.o.store.get(), reset = m.epoch !== st2.epoch || (st2.since || 0) > m.seq;
        // A relay restart or lost room sequence means its in-memory queue is gone. Re-seed it
        // from the complete local Yjs document instead of trusting a previously acknowledged cursor.
        if (reset) this.o.store.set({ epoch: m.epoch, since: m.seq || 0, sentSv: '' });
        const sv = reset || !st2.sentSv ? undefined : unb64(st2.sentSv);
        const diff = Y.encodeStateAsUpdate(this.o.doc, sv);
        if (diff.length > 2) this.send(0, diff, false, true);
        this.send(1, Y.encodeStateVector(this.o.doc), true);
        return;
      }
      if (m.t === 'sent') {
        const sv = this.pending.get(m.id);
        if (sv) { this.pending.delete(m.id); this.o.store.set({ sentSv: sv }); }
        return;
      }
      if (m.t === 'error') { this.o.onStatus(m.code === 'queue_full' ? 'relay queue full; retrying' : 'relay rejected an update'); return; }
      if (m.t !== 'm') return;
      try { await this.recv(m.d); } catch (e) { this.o.onStatus('cannot decrypt a message'); return; }
      if (m.seq) { this.o.store.set({ since: Math.max(m.seq, this.o.store.get().since || 0) }); ws.send(JSON.stringify({ t: 'ack', seq: m.seq })); }
    };
    ws.onclose = (ev) => {
      this.pending.clear(); // only acknowledged state vectors survive reconnect
      if (this.stopped) return;
      if (ev.code === 1009) { this.o.onStatus('update exceeds relay message limit; reduce file size'); return; }
      this.o.onStatus(ev.code === 4001 ? 'denied: check server token' : 'offline, retrying');
      this.rt = setTimeout(() => this.connect(), Math.min(30000, 1000 * 2 ** this.retry++));
    };
  }
  send(t, b, eph, track) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.resolve();
    // Capture the vector synchronously with this exact update. Serialize encryption and
    // transmission; commit the vector only after the relay acknowledges this message.
    const snapshot = track ? b64(Y.encodeStateVector(this.o.doc)) : null;
    const id = track ? crypto.randomUUID() : undefined;
    const p = new Uint8Array(b.length + 1); p[0] = t; p.set(b, 1);
    const run = async () => {
      if (ws !== this.ws || ws.readyState !== 1) return;
      const message = { t: 'm', e: eph || t !== 0 ? 1 : 0, d: await seal(this.k.key, p), ...(id ? { id } : {}) };
      if (ws !== this.ws || ws.readyState !== 1) return;
      if (id) this.pending.set(id, snapshot);
      try { ws.send(JSON.stringify(message)); }
      catch (e) { if (id) this.pending.delete(id); throw e; }
    };
    this.sendChain = this.sendChain.then(run, run).catch((e) => { this.o.onStatus('send failed; retrying'); console.warn('Agentic Dashboard Sync: send failed', e); });
    return this.sendChain;
  }
  async recv(d) {
    const p = await open(this.k.key, d), t = p[0], b = p.subarray(1);
    if (t === 0) return Y.applyUpdate(this.o.doc, b, 'remote');
    const diff = Y.encodeStateAsUpdate(this.o.doc, b);
    if (diff.length > 2) this.send(0, diff, true);
    if (t === 1) this.send(2, Y.encodeStateVector(this.o.doc), true);
  }
}

export const conflictText = (mine, theirs, device) => {
  const nl = (s) => (s === '' || s.endsWith('\n') ? s : s + '\n');
  return `<<<<<<< ${device} (created on this device)\n${nl(mine)}=======\n${nl(theirs)}>>>>>>> other device\n`;
};

// Device names are free text; keep them usable as a single path segment.
export const safeDevice = (s) => (s || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'device';
// Candidate name for a conflict copy. The caller uniquifies it against the vault.
export const conflictName = (path, device, when = new Date()) => {
  const i = path.lastIndexOf('.'), at = i > 0 ? i : path.length;
  return `${path.slice(0, at)} (conflict ${safeDevice(device)} ${when.toISOString().slice(0, 10)})${path.slice(at)}`;
};
