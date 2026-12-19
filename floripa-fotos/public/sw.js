/* Floripa Agora — service worker: deixa o app instalável e abre a casca do app sem rede. */
const CACHE = 'floripa-agora-v1';
const CASCA = ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/icons/icone.svg', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CASCA))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/fotos/')) return;
  // rede primeiro (sempre a versão mais nova); sem rede, usa o que estiver guardado
  const chave = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(chave, copia)); }
    return r;
  }).catch(() => caches.match(chave)));
});
