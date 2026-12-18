import http from 'node:http';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import pg from 'pg';
const {Pool}=pg, scrypt=promisify(crypto.scrypt);
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:5,idleTimeoutMillis:30000,connectionTimeoutMillis:10000,keepAlive:true});
pool.on('error',e=>console.error('Database pool error:',e.message));
const COOKIE='__Host-vault-admin', SESSION_MS=7*864e5, MAX_QUEUE=(+process.env.MAX_QUEUE_MB||200)*1048576, MAX_MESSAGE=(+process.env.MAX_MESSAGE_MB||100)*1048576, MAX_BUFFERED=4*1048576, MAX_CONNECTIONS=20, MAX_DEVICES_PER_ROOM=50, MAX_ROOMS=500, MAX_TRACKED_ROOMS=5000, TTL=(+process.env.TTL_DAYS||30)*864e5;
const epoch=crypto.randomUUID(), rooms=new Map(), seqs=new Map(), attempts=new Map();
let queuedBytes=0;
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
function safeEq(a,b){const x=Buffer.from(String(a??'')),y=Buffer.from(String(b??''));return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function json(res,status,data){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'});res.end(JSON.stringify(data))}
function cookies(h=''){const o={};for(const p of h.split(';')){const i=p.indexOf('=');if(i>0){try{o[p.slice(0,i).trim()]=decodeURIComponent(p.slice(i+1).trim())}catch{}}}return o}
function setCookie(res,v){res.setHeader('Set-Cookie',`${COOKIE}=${encodeURIComponent(v)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`)}
function clearCookie(res){res.setHeader('Set-Cookie',`${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`)}
function originOK(req){try{const origin=new URL(req.headers.origin);const host=String(req.headers['x-forwarded-host']||req.headers.host||'').split(',')[0].trim().toLowerCase();const forwarded=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim().toLowerCase();const proto=forwarded||(host.startsWith('localhost:')||host.startsWith('127.0.0.1:')?'http':'https');return !!host&&origin.host.toLowerCase()===host&&origin.protocol===proto+':'}catch{return false}}
async function body(req){let s='';for await(const c of req){s+=c;if(s.length>8192)throw Error('large')}try{return s?JSON.parse(s):{}}catch{throw Error('json')}}
async function hashPassword(p){const salt=crypto.randomBytes(16).toString('hex'),d=await scrypt(p,salt,64,{N:32768,r:8,p:1,maxmem:128*1024*1024});return 'scrypt$'+salt+'$'+Buffer.from(d).toString('hex')}
async function checkPassword(p,h){const [alg,salt,v]=String(h).split('$');if(alg!=='scrypt'||!salt||!v)return false;const a=Buffer.from(await scrypt(p,salt,64,{N:32768,r:8,p:1,maxmem:128*1024*1024})),b=Buffer.from(v,'hex');return a.length===b.length&&crypto.timingSafeEqual(a,b)}
async function session(userId,res){const raw=crypto.randomBytes(32).toString('base64url');await pool.query('INSERT INTO admin_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[sha(raw),userId,new Date(Date.now()+SESSION_MS)]);setCookie(res,raw)}
async function admin(req){const raw=cookies(req.headers.cookie)[COOKIE];if(!raw)return null;const r=await pool.query('SELECT u.id,u.username FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>NOW()',[sha(raw)]);return r.rows[0]||null}
async function initDB(){if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is required');await pool.query(`
CREATE TABLE IF NOT EXISTS admin_users(id SMALLINT PRIMARY KEY CHECK(id=1),username TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS admin_sessions(token_hash CHAR(64) PRIMARY KEY,user_id SMALLINT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,expires_at TIMESTAMPTZ NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions(expires_at);
CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`);
const configuredToken=String(process.env.SERVER_TOKEN||'');if(configuredToken&&configuredToken.length<32)throw Error('SERVER_TOKEN must be at least 32 characters.');
const seed=configuredToken||crypto.randomBytes(32).toString('base64url');
await pool.query('INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING',['server_token',seed]);
await pool.query('UPDATE app_settings SET value=$1,updated_at=NOW() WHERE key=$2 AND length(value)<32',[seed,'server_token']);
await pool.query('DELETE FROM admin_sessions WHERE expires_at<=NOW()')}
function failKey(req,u){return (req.socket.remoteAddress||'unknown')+':'+u.toLowerCase()}
function recordFailure(k,a){const now=Date.now();if(!a||now-a.first>=900000)attempts.set(k,{count:1,first:now});else a.count++;if(attempts.size>5000){for(const[key,v]of attempts)if(now-v.first>=900000)attempts.delete(key);while(attempts.size>5000)attempts.delete(attempts.keys().next().value)}}
async function api(req,res,url){
const p=url.pathname;
if(req.method==='GET'&&p==='/api/admin/status'){const r=await pool.query('SELECT 1 FROM admin_users WHERE id=1');return json(res,200,{claimed:r.rowCount>0})}
if(req.method==='POST'&&p.startsWith('/api/admin/')){
if(!originOK(req))return json(res,403,{error:'Request origin rejected.'});
const b=await body(req);
if(p==='/api/admin/claim'){
const code=String(b.setupCode||''),u=String(b.username||'').trim().toLowerCase(),pw=String(b.password||''),configured=process.env.ADMIN_SETUP_CODE||'';
if(configured.length<32)return json(res,503,{error:'Administrator setup is not enabled.'});
if(!/^[a-z0-9._-]{3,64}$/.test(u))return json(res,400,{error:'User ID must be 3–64 characters: letters, numbers, dot, underscore or hyphen.'});
if(pw.length<12||pw.length>256)return json(res,400,{error:'Password must be at least 12 characters.'});
const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(74190521)');
const ex=await c.query('SELECT id FROM admin_users WHERE id=1');if(ex.rowCount){await c.query('ROLLBACK');return json(res,409,{error:'Administrator account has already been claimed.'})}
if(!safeEq(sha(code),sha(configured))){await c.query('ROLLBACK');return json(res,403,{error:'Invalid one-time setup code.'})}
const h=await hashPassword(pw),ins=await c.query('INSERT INTO admin_users(id,username,password_hash) VALUES(1,$1,$2) ON CONFLICT DO NOTHING RETURNING id',[u,h]);
if(!ins.rowCount){await c.query('ROLLBACK');return json(res,409,{error:'Administrator account has already been claimed.'})}
await c.query('COMMIT');await session(1,res);return json(res,201,{ok:true,username:u})
}catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}}
if(p==='/api/admin/login'){
const u=String(b.username||'').trim().toLowerCase(),pw=String(b.password||''),k=failKey(req,u),a=attempts.get(k);
if(a&&a.count>=8&&Date.now()-a.first<900000)return json(res,429,{error:'Too many attempts. Wait 15 minutes.'});
const r=await pool.query('SELECT id,username,password_hash FROM admin_users WHERE id=1 AND username=$1',[u]),user=r.rows[0];
if(!user||!(await checkPassword(pw,user.password_hash))){recordFailure(k,a);return json(res,401,{error:'Invalid User ID or password.'})}
attempts.delete(k);await session(user.id,res);return json(res,200,{ok:true,username:user.username})}
if(p==='/api/admin/logout'){const raw=cookies(req.headers.cookie)[COOKIE];if(raw)await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1',[sha(raw)]);clearCookie(res);return json(res,200,{ok:true})}
}
const who=await admin(req);if(!who)return json(res,401,{error:'Administrator login required.'});
if(req.method==='GET'&&p==='/api/admin/me')return json(res,200,{username:who.username});
if(req.method==='GET'&&p==='/api/admin/token'){const r=await pool.query('SELECT value,updated_at FROM app_settings WHERE key=$1',['server_token']);return r.rows[0]?json(res,200,{token:r.rows[0].value,updatedAt:r.rows[0].updated_at}):json(res,503,{error:'Token not initialized.'})}
if(req.method==='POST'&&p==='/api/admin/token/rotate'){const next=crypto.randomBytes(32).toString('base64url');await pool.query('UPDATE app_settings SET value=$1,updated_at=NOW() WHERE key=$2',[next,'server_token']);for(const c of wss.clients){try{c.close(4001,'Server token rotated; reconnect with the new token.')}catch{}}return json(res,200,{token:next,rotatedAt:new Date().toISOString()})}
return json(res,404,{error:'Not found.'})
}
const server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://'+(req.headers.host||'localhost'));
if(u.pathname.startsWith('/api/'))return await api(req,res,u);
if(req.method==='GET'&&u.pathname==='/stats'){let q=0;for(const r of rooms.values())q+=r.q.length;return json(res,200,{rooms:rooms.size,queuedMessages:q,queuedBytes,queueLimitBytes:MAX_QUEUE,messageLimitBytes:MAX_MESSAGE})}
if(req.method==='GET'&&u.pathname==='/healthz')return json(res,200,{ok:true});
if(req.method==='GET'&&u.pathname==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY'});return res.end(await readFile(new URL('./index.html',import.meta.url)))}
if(req.method==='GET'&&(u.pathname==='/plugin/main.js'||u.pathname==='/plugin/manifest.json')){const f=u.pathname.endsWith('main.js')?'../main.js':'../manifest.json';res.writeHead(200,{'content-type':f.endsWith('.js')?'text/javascript; charset=utf-8':'application/json; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'});return res.end(await readFile(new URL(f,import.meta.url)))}
res.writeHead(404,{'content-type':'text/plain'});res.end('Not found.\n')
}catch(e){console.error('Request error:',e);if(!res.headersSent)json(res,e.message==='large'?413:e.message==='json'?400:500,{error:e.message==='large'?'Request too large.':e.message==='json'?'Invalid JSON.':'Request failed.'});else res.destroy()}});

const wss=new WebSocketServer({server,path:'/ws',maxPayload:MAX_MESSAGE});
const getRoom=id=>{let r=rooms.get(id);if(!r){const s=seqs.get(id);rooms.set(id,r={seq:s?s.seq:0,q:[],bytes:0,devs:s?s.devs:new Map(),conns:new Map(),ids:new Map()})}return r};
function prune(r){const now=Date.now();for(const[d,v]of r.devs)if(now-v.seen>TTL&&!r.conns.has(d))r.devs.delete(d);for(const[k,t]of r.ids)if(now-t>TTL)r.ids.delete(k);const min=r.devs.size?Math.min(...[...r.devs.values()].map(v=>v.ack)):r.seq;while(r.q.length&&(r.q[0].seq<=min||now-r.q[0].t>TTL)){const m=r.q.shift();r.bytes-=m.size;queuedBytes-=m.size}}
wss.on('connection',async(ws,req)=>{ws.on('error',e=>console.error('WebSocket client error:',e.message));let token='';try{const t=await pool.query('SELECT value FROM app_settings WHERE key=$1',['server_token']);token=t.rows[0]?.value||''}catch{ws.close(1011,'Authentication unavailable');return}
const u=new URL(req.url,'http://x'),g=k=>u.searchParams.get(k)||'',id=g('room'),dev=g('device');
if(!token||!safeEq(g('token'),token)||!/^[0-9a-f]{64}$/.test(id)||!/^[\w-]{8,64}$/.test(dev))return ws.close(4001,'denied');
if(wss.clients.size>MAX_CONNECTIONS){ws.close(1013,'Relay connection limit reached');return}
if(!rooms.has(id)&&rooms.size>=MAX_ROOMS){ws.close(1013,'Relay room limit reached');return}
const r=getRoom(id);prune(r);
if(!r.devs.has(dev)&&r.devs.size>=MAX_DEVICES_PER_ROOM){ws.close(1013,'Room device limit reached');return}
const since=Math.min(g('epoch')===epoch?+g('since')||0:0,r.seq),socks=r.conns.get(dev)||new Set();socks.add(ws);r.conns.set(dev,socks);
const prev=r.devs.get(dev);r.devs.set(dev,{ack:Math.min(Math.max(prev?prev.ack:0,since),r.seq),seen:Date.now()});seqs.set(id,{seq:r.seq,devs:r.devs,seen:Date.now()});
ws.alive=true;ws.on('pong',()=>ws.alive=true);ws.send(JSON.stringify({t:'hi',epoch,seq:r.seq}));for(const m of r.q)if(m.seq>since){if(ws.bufferedAmount>MAX_BUFFERED){ws.close(1013,'Slow consumer; reconnect to resume');break}ws.send(JSON.stringify({t:'m',seq:m.seq,d:m.d}))}
const others=msg=>{const s=JSON.stringify(msg);for(const group of r.conns.values())for(const peer of group)if(peer!==ws&&peer.readyState===1){if(peer.bufferedAmount>MAX_BUFFERED){peer.close(1013,'Slow consumer; reconnect to resume');continue}peer.send(s)}};
ws.on('message',(raw,isBinary)=>{let m;try{if(isBinary)return;m=JSON.parse(raw)}catch{return}const me=r.devs.get(dev);if(me)me.seen=Date.now();
if(m.t==='ack'){if(me)me.ack=Math.max(me.ack,+m.seq||0);prune(r)}
else if(m.t==='m'&&typeof m.d==='string'){
  const size=Buffer.byteLength(m.d,'utf8'), messageId=typeof m.id==='string'&&m.id.length<=128?m.id:'';
  const dedupeKey=messageId?dev+':'+messageId:'';
  if(dedupeKey&&r.ids.has(dedupeKey)){ws.send(JSON.stringify({t:'sent',id:messageId}));return}
  if(size>MAX_MESSAGE){if(messageId)ws.send(JSON.stringify({t:'error',id:messageId,code:'too_large'}));ws.close(1009,'Message exceeds relay limit');return}
  if(m.e){others({t:'m',d:m.d});if(messageId)ws.send(JSON.stringify({t:'sent',id:messageId}));return}
  if(queuedBytes+size>MAX_QUEUE){if(messageId)ws.send(JSON.stringify({t:'error',id:messageId,code:'queue_full'}));ws.close(1013,'Relay queue full; retry later');return}
  const seq=++r.seq;seqs.set(id,{seq,devs:r.devs,seen:Date.now()});r.q.push({seq,d:m.d,size,t:Date.now()});r.bytes+=size;queuedBytes+=size;if(dedupeKey){r.ids.set(dedupeKey,Date.now());while(r.ids.size>10000)r.ids.delete(r.ids.keys().next().value)}if(me)me.ack=Math.max(me.ack,seq);others({t:'m',seq,d:m.d});if(messageId)ws.send(JSON.stringify({t:'sent',id:messageId}));prune(r);if(seqs.size>MAX_TRACKED_ROOMS){for(const k of seqs.keys()){if(seqs.size<=MAX_TRACKED_ROOMS)break;if(!rooms.has(k))seqs.delete(k)}}
}});
ws.on('close',()=>{const group=r.conns.get(dev);if(group){group.delete(ws);if(!group.size)r.conns.delete(dev)}prune(r);if(!r.conns.size&&!r.q.length)rooms.delete(id)})});
setInterval(()=>{wss.clients.forEach(c=>{if(!c.alive)return c.terminate();c.alive=false;c.ping()});const now=Date.now();for(const[id,s]of seqs)if(!rooms.has(id)&&now-s.seen>TTL)seqs.delete(id);for(const[k,a]of attempts)if(now-a.first>900000)attempts.delete(k)},30000).unref();
await initDB();server.listen(process.env.PORT||3000,()=>console.log('vault-sync relay and admin dashboard ready',epoch));