import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { storageStatusCopy } from '../src/storage.js';

function createSwHarness(source, scope, initialFiles = {}) {
  const listeners = new Map();
  const cacheMap = new Map();
  let skipWaitingCalled = false;
  let deletedCaches = [];

  const getCache = (name) => {
    if (!cacheMap.has(name)) cacheMap.set(name, new Map());
    const store = cacheMap.get(name);
    return {
      async match(key) {
        return store.get(key) ?? null;
      },
      async put(key, value) {
        store.set(key, value);
      },
      async keys() {
        return [...store.keys()];
      },
      async delete(key) {
        return store.delete(key);
      },
    };
  };

  let fetchImpl = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    if (url in initialFiles) {
      const body = initialFiles[url];
      return {
        ok: true,
        status: 200,
        clone() {
          return this;
        },
        async arrayBuffer() {
          return Buffer.from(body);
        },
      };
    }
    return { ok: false, status: 404 };
  };

  const selfObj = {
    registration: { scope },
    clients: { async claim() {} },
    skipWaiting() {
      skipWaitingCalled = true;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };

  const context = {
    self: selfObj,
    URL,
    Request: class Request {
      constructor(url, init = {}) {
        this.url = url;
        this.method = init.method ?? 'GET';
      }
    },
    Set,
    Map,
    Promise,
    crypto: {
      subtle: {
        async digest(algo, buf) {
          assert.equal(algo, 'SHA-256');
          return createHash('sha256').update(Buffer.from(buf)).digest();
        },
      },
    },
    caches: {
      async open(name) {
        return getCache(name);
      },
      async keys() {
        return [...cacheMap.keys()];
      },
      async delete(name) {
        deletedCaches.push(name);
        return cacheMap.delete(name);
      },
    },
    fetch: (req) => fetchImpl(req),
  };

  vm.runInNewContext(source, context);

  return {
    listeners,
    cacheMap,
    get deletedCaches() {
      return deletedCaches;
    },
    get skipWaitingCalled() {
      return skipWaitingCalled;
    },
    setFetch(fn) {
      fetchImpl = fn;
    },
  };
}

test('transient single-asset failure aborts install and retry succeeds', async () => {
  const scope = 'https://example.com/app/';
  const raw = await readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const fileA = 'index.html';
  const fileB = 'scan.svg';
  const bodyA = '<html></html>';
  const bodyB = '<svg></svg>';
  const hashA = createHash('sha256').update(bodyA).digest('hex');
  const hashB = createHash('sha256').update(bodyB).digest('hex');

  const source = `
    const REVISION = 'v1';
    const FILES = ${JSON.stringify([fileA, fileB])};
    const HASHES = ${JSON.stringify({ [fileA]: hashA, [fileB]: hashB })};
    ${raw}
  `;

  const harness = createSwHarness(source, scope, {
    [`${scope}${fileA}`]: bodyA,
    [`${scope}${fileB}`]: bodyB,
  });

  let failOnce = true;
  harness.setFetch(async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    if (failOnce && url === `${scope}${fileB}`) {
      failOnce = false;
      return { ok: false, status: 503 };
    }
    const body = url === `${scope}${fileA}` ? bodyA : bodyB;
    return {
      ok: true,
      status: 200,
      clone() {
        return this;
      },
      async arrayBuffer() {
        return Buffer.from(body);
      },
    };
  });

  const installHandler = harness.listeners.get('install');
  let waitPromise;
  await assert.rejects(async () => {
    installHandler({
      waitUntil(p) {
        waitPromise = p;
      },
    });
    await waitPromise;
  });

  assert.ok(harness.deletedCaches.includes(`skunk-scan:${scope}:v1`));

  installHandler({
    waitUntil(p) {
      waitPromise = p;
    },
  });
  await waitPromise;

  const messageHandler = harness.listeners.get('message');
  let replyPayload;
  let msgPromise;
  messageHandler({
    data: { type: 'skunk:precache-status' },
    ports: [{ postMessage(payload) { replyPayload = payload; } }],
    waitUntil(p) {
      msgPromise = p;
    },
  });
  await msgPromise;
  assert.equal(replyPayload.complete, true);
  assert.deepEqual([...replyPayload.missing], []);
});

test('cache loss is detected by precache-status and storageStatusCopy never reports offline-ready', async () => {
  const scope = 'https://example.com/app/';
  const raw = await readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const fileA = 'index.html';
  const fileB = 'scan.svg';
  const bodyA = '<html></html>';
  const bodyB = '<svg></svg>';
  const hashA = createHash('sha256').update(bodyA).digest('hex');
  const hashB = createHash('sha256').update(bodyB).digest('hex');

  const source = `
    const REVISION = 'v1';
    const FILES = ${JSON.stringify([fileA, fileB])};
    const HASHES = ${JSON.stringify({ [fileA]: hashA, [fileB]: hashB })};
    ${raw}
  `;

  const harness = createSwHarness(source, scope, {
    [`${scope}${fileA}`]: bodyA,
    [`${scope}${fileB}`]: bodyB,
  });

  const installHandler = harness.listeners.get('install');
  let waitPromise;
  installHandler({
    waitUntil(p) {
      waitPromise = p;
    },
  });
  await waitPromise;

  const cache = harness.cacheMap.get(`skunk-scan:${scope}:v1`);
  cache.delete(`${scope}${fileB}`);

  const messageHandler = harness.listeners.get('message');
  let replyPayload;
  let msgPromise;
  messageHandler({
    data: { type: 'skunk:precache-status' },
    ports: [{ postMessage(payload) { replyPayload = payload; } }],
    waitUntil(p) {
      msgPromise = p;
    },
  });
  await msgPromise;

  assert.equal(replyPayload.complete, false);
  assert.deepEqual([...replyPayload.missing], [fileB]);

  const copy = storageStatusCopy({ offlineReady: false, swState: 'failed' });
  assert.equal(copy.canRetrySw, true);
  assert.match(copy.offlineLabel, /실패/);
});

test('waiting update exposes user-controlled apply state and SKIP_WAITING activates', async () => {
  const copy = storageStatusCopy({ offlineReady: true, swState: 'waiting' });
  assert.equal(copy.swUpdateWaiting, true);
  assert.match(copy.offlineLabel, /새 버전/);

  const scope = 'https://example.com/app/';
  const raw = await readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const source = `
    const REVISION = 'v2';
    const FILES = ['index.html'];
    const HASHES = {};
    ${raw}
  `;
  const harness = createSwHarness(source, scope, { [`${scope}index.html`]: '<html></html>' });
  const messageHandler = harness.listeners.get('message');
  messageHandler({ data: { type: 'SKIP_WAITING' } });
  assert.equal(harness.skipWaitingCalled, true);
});

test('offline restart serves precached entry when network is unavailable', async () => {
  const scope = 'https://example.com/app/';
  const raw = await readFile(new URL('../src/sw.js', import.meta.url), 'utf8');
  const bodyA = '<html>offline-ok</html>';
  const hashA = createHash('sha256').update(bodyA).digest('hex');
  const source = `
    const REVISION = 'v1';
    const FILES = ['index.html'];
    const HASHES = { 'index.html': '${hashA}' };
    ${raw}
  `;
  const harness = createSwHarness(source, scope, { [`${scope}index.html`]: bodyA });

  const installHandler = harness.listeners.get('install');
  let waitPromise;
  installHandler({
    waitUntil(p) {
      waitPromise = p;
    },
  });
  await waitPromise;

  harness.setFetch(async () => {
    throw new Error('Network offline');
  });

  const fetchHandler = harness.listeners.get('fetch');
  let responsePromise;
  fetchHandler({
    request: { method: 'GET', mode: 'navigate', url: scope },
    respondWith(p) {
      responsePromise = p;
    },
  });
  const res = await responsePromise;
  assert.equal(res.ok, true);
  const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
  assert.equal(text, bodyA);
});
