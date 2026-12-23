// Opens the locked files of the preview inside the visitor's own browser. Without the password they are only noise.
const BASE = new URL('./', self.registration?.scope ?? self.location.href).pathname, APP = `${BASE}app/`, SIZE = 1 << 20, AHEAD = 4;
let state = null; const recent = new Map();
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => { if (e.data === 'fresh') { state = null; recent.clear(); } });
const key = () => new Promise((ok) => { const r = indexedDB.open('preview-lock', 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onerror = () => ok(null); r.onsuccess = () => { const d = r.result, q = d.transaction('k').objectStore('k').get('key'); q.onsuccess = () => { d.close(); ok(q.result ?? null); }; q.onerror = () => { d.close(); ok(null); }; }; });
const open = async (k, bytes, name) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(name) }, k, bytes.subarray(12)));
async function ready(again) {
  if (state && !again) return state; const k = await key(); if (!k) return null;
  try { const r = await fetch(`${BASE}x/list.bin`, { cache: 'no-cache' }); state = { k, files: JSON.parse(new TextDecoder().decode(await open(k, new Uint8Array(await r.arrayBuffer()), 'list'))) }; } catch { if (!state) return null; }
  return state;
}
async function piece(s, f, i) {
  const id = `${f.name}/${i}`; let p = recent.get(id); if (p) { recent.delete(id); recent.set(id, p); return p; }
  p = (async () => {
    for (let go = 0; ; go++) { // each piece is a small file of its own; one that stalls is asked for again
      try { const r = await fetch(`${BASE}x/${f.name}-${i}.bin`, { signal: AbortSignal.timeout(15000 + go * 15000) }); if (!r.ok) throw new Error('missing'); return await open(s.k, new Uint8Array(await r.arrayBuffer()), `${f.name}/${i}`); } catch (e) { if (go >= 3) throw e; await new Promise((ok) => setTimeout(ok, 400 * (go + 1))); }
    }
  })(); recent.set(id, p); p.catch(() => recent.delete(id)); if (recent.size > 70) recent.delete(recent.keys().next().value); return p;
}
async function serve(req) {
  const u = new URL(req.url), s = await ready(req.mode === 'navigate'); if (!s) return req.mode === 'navigate' ? Response.redirect(BASE, 302) : new Response('locked', { status: 403 });
  const f = s.files[decodeURIComponent(u.pathname.slice(APP.length)) || 'index.html']; if (!f) return new Response('not found', { status: 404 });
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? ''), a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], f.size - 1) : f.size - 1; if (a >= f.size && f.size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${f.size}` } });
  const head = { 'content-type': f.type, 'content-length': String(b - a + 1), 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }; if (m) head['content-range'] = `bytes ${a}-${b}/${f.size}`;
  let i = Math.floor(a / SIZE); const end = Math.floor(Math.max(b, 0) / SIZE), cut = async (i) => (await piece(s, f, i)).slice(Math.max(0, a - i * SIZE), Math.min(SIZE, b + 1 - i * SIZE));
  const body = i === end ? await cut(i) : new ReadableStream({ async pull(c) { try { for (let k = 1; k <= AHEAD && i + k <= end; k++) piece(s, f, i + k).catch(() => {}); c.enqueue(await cut(i)); if (i++ >= end) c.close(); } catch (e) { c.error(e); } } });
  return new Response(body, { status: m ? 206 : 200, headers: head });
}
self.addEventListener('fetch', (e) => { const u = new URL(e.request.url); if (u.origin === location.origin && u.pathname.startsWith(APP)) e.respondWith(serve(e.request).catch(() => new Response('The preview could not be loaded. Please check your connection.', { status: 502 }))); });
