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
    [`${scope}scan.svg`, 'SCAN_SVG'],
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

test('service worker serves app shell only for entry URLs, serves precached static files, and lets unknown paths fall through', async () => {
  const scope = 'https://example.com/app/';
  const source = await readFile(new URL('../dist/sw.js', import.meta.url), 'utf8');
  const { listeners } = createMockSw(source, scope);
  const fetchHandler = listeners.get('fetch');
  assert.ok(fetchHandler);

  const dispatch = (request) => {
    let responsePromise = null;
    fetchHandler({
      request,
      respondWith(promise) {
        responsePromise = promise;
      },
    });
    return responsePromise;
  };

  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: scope }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}#doc/123` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}index.html` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}?x=1` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}?x=1#doc/123` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}index.html?x=1` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}licenses/third-party-notices.txt` }),
    'NOTICES_TXT',
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}licenses/third-party-notices.txt?x=1` }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}not-found` }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}doc/123` }),
    null,
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'no-cors', url: `${scope}scan.svg` }),
    'SCAN_SVG',
  );
});
