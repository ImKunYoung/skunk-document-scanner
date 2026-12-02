const scope = self.registration.scope;
const prefix = `skunk-scan:${scope}:`;
const cacheName = prefix + REVISION;
const urls = new Set(FILES.map((file) => new URL(file, scope).href));
const entry = new URL('index.html', scope).href;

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
  const url = request.url;
  const navigation = request.mode === 'navigate' && url.startsWith(scope);
  if (!navigation && !urls.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(urls.has(url) ? url : entry)) ?? fetch(request);
  })());
});
