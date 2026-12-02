// Agentic Dashboard Sync relay. It never sees note content: every message is encrypted by the plugins.
// It keeps no files. It holds encrypted edits in memory only until every known device has acknowledged them.
import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

const TOKEN = process.env.SERVER_TOKEN || ''; // optional: stops strangers using your relay
const MAX_QUEUE = (+process.env.MAX_QUEUE_MB || 100) * 1048576; // per room, oldest dropped first
const TTL = (+process.env.TTL_DAYS || 30) * 864e5; // undelivered edits and silent devices expire
const epoch = crypto.randomUUID(); // changes on restart, so devices know the queue was lost
const rooms = new Map();

const getRoom = (id) => {
  let r = rooms.get(id);
  if (!r) rooms.set(id, (r = { seq: 0, q: [], bytes: 0, devs: new Map(), conns: new Map() }));
  return r;
};

function prune(r) {
  const now = Date.now();
  for (const [d, v] of r.devs) if (now - v.seen > TTL && !r.conns.has(d)) r.devs.delete(d);
  const min = r.devs.size ? Math.min(...[...r.devs.values()].map((v) => v.ack)) : r.seq;
  while (r.q.length && (r.q[0].seq <= min || r.bytes > MAX_QUEUE || now - r.q[0].t > TTL)) r.bytes -= r.q.shift().d.length;
}

const server = http.createServer((req, res) => {
  if (req.url === '/stats') { // counts only, never content
    let queued = 0; for (const r of rooms.values()) queued += r.q.length;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ rooms: rooms.size, queuedMessages: queued }));
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('Agentic Dashboard Sync relay is running.\nIt stores no notes, only encrypted undelivered edits in memory.\n');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1048576 });

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x');
  const g = (k) => u.searchParams.get(k) || '';
  const id = g('room'), dev = g('device');
  if ((TOKEN && g('token') !== TOKEN) || !/^[0-9a-f]{64}$/.test(id) || !/^[\w-]{8,64}$/.test(dev)) return ws.close(4001, 'denied');
  const r = getRoom(id);
  const since = g('epoch') === epoch ? +g('since') || 0 : 0;
  const old = r.conns.get(dev);
  if (old && old !== ws) old.close(4002, 'replaced');
  r.conns.set(dev, ws);
  r.devs.set(dev, { ack: since, seen: Date.now() });
  ws.alive = true; ws.on('pong', () => (ws.alive = true));
  ws.send(JSON.stringify({ t: 'hi', epoch, seq: r.seq }));
  for (const m of r.q) if (m.seq > since) ws.send(JSON.stringify({ t: 'm', seq: m.seq, d: m.d }));

  const others = (msg) => { const s = JSON.stringify(msg); for (const [d, c] of r.conns) if (d !== dev && c.readyState === 1) c.send(s); };
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const me = r.devs.get(dev); if (me) me.seen = Date.now();
    if (m.t === 'ack') { if (me) me.ack = Math.max(me.ack, +m.seq || 0); prune(r); }
    else if (m.t === 'm' && typeof m.d === 'string') {
      if (m.e) return others({ t: 'm', d: m.d }); // live-only message, never queued
      const seq = ++r.seq;
      r.q.push({ seq, d: m.d, t: Date.now() }); r.bytes += m.d.length;
      if (me) me.ack = Math.max(me.ack, seq);
      others({ t: 'm', seq, d: m.d }); prune(r);
    }
  });
  ws.on('close', () => {
    if (r.conns.get(dev) === ws) r.conns.delete(dev);
    prune(r); if (!r.conns.size && !r.q.length) rooms.delete(id);
  });
});

setInterval(() => wss.clients.forEach((c) => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 30000);
server.listen(process.env.PORT || 3000, () => console.log('agentic-dashboard-sync relay up, epoch', epoch));
