/* Tikrar offline helper.
   - The app page itself: network first, so updates show up; the saved copy is used with no internet.
   - Firebase code and fonts: saved the first time, then used from the phone.
   - Recordings (your own and Al-Husary): played from the phone once downloaded. */
const SHELL = 'tikrar-shell-v2';
const LIBS = 'tikrar-libs-v1';
const AUDIO = 'tikrar-audio'; // never renamed, so downloaded recordings survive app updates
const SHELL_FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k.startsWith('tikrar-') && ![SHELL, LIBS, AUDIO].includes(k)).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

function isAudio(url) {
  // Only the audio file itself. Firebase link lookups (no alt=media) carry the sign-in and must go straight through.
  if (url.hostname === 'firebasestorage.googleapis.com') return url.searchParams.get('alt') === 'media';
  return url.hostname === 'everyayah.com' || /\.(mp3|m4a|wav|ogg|webm|aac)$/i.test(url.pathname);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (isAudio(url)) { e.respondWith(audio(req)); return; }

  if (req.mode === 'navigate' || (url.origin === location.origin)) {
    e.respondWith(shell(req));
    return;
  }

  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    e.respondWith(cacheFirst(req, LIBS));
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(staleWhileRevalidate(req, LIBS));
    return;
  }
  // everything else (Firestore, sign-in) goes straight to the network; Firestore keeps its own offline copy
});

async function shell(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req.mode === 'navigate' ? './index.html' : req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('./index.html') : null);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}

async function staleWhileRevalidate(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') cache.put(req, res.clone()); return res; }).catch(() => hit);
  return hit || net;
}

/* Audio is saved whole (no Range header), then served in pieces when the player asks to jump to a word. */
async function audio(req) {
  const cache = await caches.open(AUDIO);
  const key = req.url;
  let hit = await cache.match(key);
  if (!hit) {
    try {
      let res;
      try { res = await fetch(key, { mode: 'cors', credentials: 'omit' }); }
      catch (e) { res = await fetch(key, { mode: 'no-cors', credentials: 'omit' }); }
      if (res.ok || res.type === 'opaque') { await cache.put(key, res.clone()); hit = res; }
      else return res;
    } catch (err) {
      return fetch(req);
    }
    hit = await cache.match(key) || hit;
  }
  return ranged(req, hit);
}

async function ranged(req, res) {
  const range = req.headers.get('range');
  if (!range || res.type === 'opaque') return res;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return res;
  const buf = await res.arrayBuffer();
  const size = buf.byteLength;
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
  let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1;
  start = Math.max(0, start); end = Math.min(size - 1, end);
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes'
    }
  });
}
