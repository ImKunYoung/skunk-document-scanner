import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

function createMockSw(source, scope) {
  const listeners = new Map();
  const matched = [];
  const cachedResponses = new Map([
    [`${scope}index.html`, 'INDEX_HTML'],
    [`${scope}licenses/third-party-notices.txt`, 'NOTICES_TXT'],
    [`${scope}assets/app.js`, 'APP_JS'],
  ]);

  const cache = {
    async match(key) {
      matched.push(key);
      return cachedResponses.get(key) ?? null;
    },
    async addAll() {},
  };

  const selfObj = {
    registration: { scope },
    clients: { async claim() {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };

  const context = {
    self: selfObj,
    URL,
    Request,
    Set,
    Promise,
    caches: {
      async open() {
        return cache;
      },
      async keys() {
        return [];
      },
      async delete() {
        return true;
      },
    },
    fetch: async () => 'NETWORK_FALLBACK',
  };

  vm.runInNewContext(source, context);
  return { listeners, matched };
}

test('service worker serves precached static files on navigation instead of index.html', async () => {
  const scope = 'https://example.com/app/';
  const source = await readFile(new URL('../dist/sw.js', import.meta.url), 'utf8');
  const { listeners } = createMockSw(source, scope);
  const fetchHandler = listeners.get('fetch');
  assert.ok(fetchHandler);

  let noticeResponsePromise;
  fetchHandler({
    request: {
      method: 'GET',
      mode: 'navigate',
      url: `${scope}licenses/third-party-notices.txt`,
    },
    respondWith(promise) {
      noticeResponsePromise = promise;
    },
  });
  assert.equal(await noticeResponsePromise, 'NOTICES_TXT');

  let routeResponsePromise;
  fetchHandler({
    request: {
      method: 'GET',
      mode: 'navigate',
      url: `${scope}doc/123`,
    },
    respondWith(promise) {
      routeResponsePromise = promise;
    },
  });
  assert.equal(await routeResponsePromise, 'INDEX_HTML');
});
