import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const swSource = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');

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
    Map,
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
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}licenses/third-party-notices.txt?x=1` }),
    'NOTICES_TXT',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}scan.svg#fragment` }),
    'SCAN_SVG',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'no-cors', url: `${scope}scan.svg` }),
    'SCAN_SVG',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'no-cors', url: `${scope}scan.svg?v=2` }),
    'SCAN_SVG',
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}not-found` }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}not-found?x=1` }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}doc/123` }),
    null,
  );
  assert.equal(
    dispatch({ method: 'POST', mode: 'navigate', url: scope }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: 'https://other.example/app/' }),
    null,
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: 'https://other.example/app/scan.svg' }),
    null,
  );
});

test('service worker serves app shell and precached static files at the root scope', async () => {
  const scope = 'https://example.com/';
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
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}#doc=abc` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}index.html#doc=abc` }),
    'INDEX_HTML',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}licenses/third-party-notices.txt` }),
    'NOTICES_TXT',
  );
  assert.equal(
    await dispatch({ method: 'GET', mode: 'navigate', url: `${scope}scan.svg?v=2` }),
    'SCAN_SVG',
  );
  assert.equal(
    dispatch({ method: 'GET', mode: 'navigate', url: `${scope}missing` }),
    null,
  );
});

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function createRelease(version, htmlContent, chunkContent) {
  const chunkFile = `assets/index-${version}.js`;
  const files = ['index.html', chunkFile];
  const hashes = {
    'index.html': sha256(htmlContent),
    [chunkFile]: sha256(chunkContent),
  };
  const revision = sha256(`${version}:${hashes['index.html']}:${hashes[chunkFile]}`).slice(0, 16);
  return { revision, files, hashes, contents: { 'index.html': htmlContent, [chunkFile]: chunkContent } };
}

function createSwEnv(release, fetchHandler, store = new Map()) {
  const listeners = new Map();
  const caches = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const map = store.get(name);
      return {
        async put(url, res) {
          map.set(url, res);
        },
        async match(url) {
          return map.get(url);
        },
      };
    },
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
  };

  const self = {
    registration: { scope: 'https://example.com/app/' },
    clients: { async claim() {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };

  const code = `const REVISION = ${JSON.stringify(release.revision)};\nconst FILES = ${JSON.stringify(release.files)};\nconst HASHES = ${JSON.stringify(release.hashes)};\n${swSource}`;
  vm.runInNewContext(code, {
    self,
    caches,
    fetch: fetchHandler,
    Request,
    URL,
    Set,
    Map,
    Promise,
    Error,
    Uint8Array,
    crypto: globalThis.crypto,
  });

  return {
    store,
    async dispatch(type) {
      const fn = listeners.get(type);
      let promise;
      fn({ waitUntil(p) { promise = p; } });
      return promise;
    },
  };
}

function makeResponse(body, status = 200) {
  return new Response(body, { status });
}

test('sw install rejects mixed release HTML and preserves existing cache', async () => {
  const releaseA = createRelease('A', '<html><script src="assets/index-A.js"></script></html>', 'console.log("A")');
  const releaseB = createRelease('B', '<html><script src="assets/index-B.js"></script></html>', 'console.log("B")');
  const store = new Map();

  const envA = createSwEnv(releaseA, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    return makeResponse(releaseA.contents[path]);
  }, store);
  await envA.dispatch('install');
  await envA.dispatch('activate');

  const cacheKeyA = `skunk-scan:https://example.com/app/:${releaseA.revision}`;
  assert.equal(store.has(cacheKeyA), true);
  assert.equal(store.get(cacheKeyA).size, 2);

  const envBMixed = createSwEnv(releaseB, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    if (path === 'index.html') return makeResponse(releaseA.contents['index.html']);
    return makeResponse(releaseB.contents[path]);
  }, store);

  await assert.rejects(() => envBMixed.dispatch('install'), /Integrity mismatch/);

  const cacheKeyB = `skunk-scan:https://example.com/app/:${releaseB.revision}`;
  assert.equal(store.has(cacheKeyB), false, 'partial cache for failed install must be deleted');
  assert.equal(store.has(cacheKeyA), true, 'existing release A cache must be preserved');

  const envB = createSwEnv(releaseB, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    return makeResponse(releaseB.contents[path]);
  }, store);
  await envB.dispatch('install');
  await envB.dispatch('activate');

  assert.equal(store.has(cacheKeyB), true);
  assert.equal(store.has(cacheKeyA), false);
});
