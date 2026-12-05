const scope = self.registration.scope;
const prefix = `skunk-scan:${scope}:`;
const cacheName = prefix + REVISION;
const urls = new Set(FILES.map((file) => new URL(file, scope).href));
const entry = new URL('index.html', scope).href;
const scopeUrl = new URL(scope);
const entryUrl = new URL('index.html', scope);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...urls].map((url) => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const parsed = new URL(request.url);
  const url = request.url.split('#')[0];
  const isEntry = request.mode === 'navigate'
    && parsed.origin === scopeUrl.origin
    && (parsed.pathname === scopeUrl.pathname || parsed.pathname === entryUrl.pathname);
  if (!isEntry && !urls.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(isEntry ? entry : url)) ?? fetch(request);
  })());
});
