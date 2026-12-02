import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSource = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');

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

  // 1. Install and activate Release A normally
  const envA = createSwEnv(releaseA, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    return makeResponse(releaseA.contents[path]);
  }, store);
  await envA.dispatch('install');
  await envA.dispatch('activate');

  const cacheKeyA = `skunk-scan:https://example.com/app/:${releaseA.revision}`;
  assert.equal(store.has(cacheKeyA), true);
  assert.equal(store.get(cacheKeyA).size, 2);

  // 2. Attempt to install Release B, but server returns Release A's index.html (mixed release)
  const envBMixed = createSwEnv(releaseB, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    if (path === 'index.html') return makeResponse(releaseA.contents['index.html']);
    return makeResponse(releaseB.contents[path]);
  }, store);

  await assert.rejects(() => envBMixed.dispatch('install'), /Integrity mismatch/);

  const cacheKeyB = `skunk-scan:https://example.com/app/:${releaseB.revision}`;
  assert.equal(store.has(cacheKeyB), false, 'partial cache for failed install must be deleted');
  assert.equal(store.has(cacheKeyA), true, 'existing release A cache must be preserved');

  // 3. Normal update to Release B succeeds and replaces Release A cache on activate
  const envB = createSwEnv(releaseB, async (req) => {
    const path = new URL(req.url).pathname.replace('/app/', '');
    return makeResponse(releaseB.contents[path]);
  }, store);
  await envB.dispatch('install');
  await envB.dispatch('activate');

  assert.equal(store.has(cacheKeyB), true);
  assert.equal(store.has(cacheKeyA), false);
});
