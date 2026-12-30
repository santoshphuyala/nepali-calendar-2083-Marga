/* Offline app-shell cache for Nepali Calendar. Bump CACHE when the shell changes. */
const CACHE = 'npcal-v11';
const FILES = [
  './', './index.html', './xlsx.full.min.js', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon.svg'
];
const SHELL = new Set(FILES.map(path => new URL(path, self.location.href).pathname));
const SCOPE = new URL(self.registration && self.registration.scope || './', self.location.href);
const API_PATH = new URL('api/', SCOPE).pathname;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('npcal-') && key !== CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  /* Backup responses can contain private data and must never be served from
     Cache Storage. In particular, do not let a stale GET /api/backup/latest
     survive a server-side restore or a newer backup. */
  const isApi = url.pathname === API_PATH.slice(0, -1) ||
    url.pathname.startsWith(API_PATH) || url.pathname.startsWith('/api/');
  if (isApi) {
    event.respondWith(fetch(new Request(request, { cache: 'no-store' })));
    return;
  }

  const isHtml = request.mode === 'navigate' || /\.html?$/.test(url.pathname) ||
    url.pathname === '/' || url.pathname.endsWith('/');
  if (isHtml) {
    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put('./index.html', copy)).catch(() => {});
        }
        return response;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  /* Cache only the explicit app shell. Arbitrary same-origin JSON, backups,
     credentials, or future private endpoints must remain network-only. */
  if (!SHELL.has(url.pathname)) {
    event.respondWith(fetch(request));
    return;
  }
  event.respondWith(
    caches.match(request).then(hit => hit || fetch(request).then(response => {
      if (response.ok) {
        caches.open(CACHE).then(cache => cache.put(request, response.clone())).catch(() => {});
      }
      return response;
    }))
  );
});
