const scope = self.registration.scope;
const prefix = `skunk-scan:${scope}:`;
const cacheName = prefix + REVISION;
const urls = new Set(FILES.map((file) => new URL(file, scope).href));
const entry = new URL('index.html', scope).href;
const expectedHashes = new Map(FILES.map((file) => [new URL(file, scope).href, HASHES[file]]));

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await Promise.all([...urls].map(async (url) => {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
        const expected = expectedHashes.get(url);
        if (expected) {
          const buf = await res.clone().arrayBuffer();
          const actual = await sha256Hex(buf);
          if (actual !== expected) {
            throw new Error(`Integrity mismatch for ${url}`);
          }
        }
        await cache.put(url, res);
      }));
    } catch (err) {
      await caches.delete(cacheName);
      throw err;
    }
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
    return (await cache.match(navigation ? entry : url)) ?? fetch(request);
  })());
});
