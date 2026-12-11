import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { describeOcrResourceStatus, describePdfResourceStatus, ocrResourceGroups } from '../src/actions.js';

const scope = 'https://example.com/app/';
const swSource = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function injectedConstant(source, name) {
  const match = source.match(new RegExp(`const ${name} = ([^;]+);`));
  assert.ok(match, `${name} should be present in dist/sw.js`);
  return JSON.parse(match[1]);
}

function requestUrl(value) {
  return typeof value === 'string' ? value : value.url;
}

function makeRelease(revision, coreContents, optionalContents, groups, decodedHashes = {}) {
  const hashes = {};
  for (const [file, content] of [...Object.entries(coreContents), ...Object.entries(optionalContents)]) {
    hashes[file] = sha256(content);
  }
  return {
    revision,
    files: Object.keys(coreContents),
    optionalFiles: Object.keys(optionalContents),
    groups,
    hashes,
    decodedHashes,
    contents: { ...coreContents, ...optionalContents },
  };
}

function createOptionalEnv(release, fetchImpl, store = new Map()) {
  const listeners = new Map();
  const caches = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const map = store.get(name);
      return {
        async put(key, response) {
          map.set(requestUrl(key), response);
        },
        async match(key) {
          return map.get(requestUrl(key)) ?? null;
        },
        async keys() {
          return [...map.keys()].map((url) => ({ url }));
        },
        async delete(key) {
          return map.delete(requestUrl(key));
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
    registration: { scope },
    clients: { async claim() {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };
  const code = [
    `const REVISION = ${JSON.stringify(release.revision)};`,
    `const FILES = ${JSON.stringify(release.files)};`,
    `const OPTIONAL_FILES = ${JSON.stringify(release.optionalFiles)};`,
    `const OPTIONAL_GROUPS = ${JSON.stringify(release.groups)};`,
    `const DECODED_HASHES = ${JSON.stringify(release.decodedHashes ?? {})};`,
    `const HASHES = ${JSON.stringify(release.hashes)};`,
    swSource,
  ].join('\n');
  vm.runInNewContext(code, {
    self,
    caches,
    fetch: fetchImpl,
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
      let promise;
      listeners.get(type)({ waitUntil(p) { promise = p; } });
      return promise;
    },
    async sendMessage(data) {
      const messages = [];
      const port = {
        postMessage(message) {
          messages.push(message);
        },
      };
      let promise;
      listeners.get('message')({
        data,
        ports: [port],
        waitUntil(p) { promise = p; },
      });
      await promise;
      return messages;
    },
    async fetchUrl(url) {
      let promise = null;
      listeners.get('fetch')({
        request: { method: 'GET', mode: 'no-cors', url },
        respondWith(p) { promise = p; },
      });
      return promise ? await promise : null;
    },
  };
}

function countingFetch(release, requests, online = { value: true }) {
  return async (request) => {
    const url = requestUrl(request);
    requests.push(url);
    if (!online.value) throw new Error('offline');
    const relative = new URL(url).pathname.replace('/app/', '');
    const content = release.contents[relative];
    if (content === undefined) return new Response('missing', { status: 404 });
    return new Response(content);
  };
}

const optionalContents = {
  'assets/kor.traineddata-test.gz': 'kor-model',
  'assets/eng.traineddata-test.gz': 'eng-model',
  'assets/tesseract-core-lstm-test.js': 'ocr-core',
  'assets/worker.min-test.js': 'ocr-worker',
  'assets/GowunDodum-test.ttf': 'pdf-font',
};
const optionalGroups = {
  'ocr-kor': ['assets/kor.traineddata-test.gz', 'assets/tesseract-core-lstm-test.js', 'assets/worker.min-test.js'],
  'ocr-eng': ['assets/eng.traineddata-test.gz', 'assets/tesseract-core-lstm-test.js', 'assets/worker.min-test.js'],
  'pdf-searchable': ['assets/GowunDodum-test.ttf'],
};

test('build separates basic precache from OCR and searchable PDF resources', () => {
  const sw = readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8');
  const files = injectedConstant(sw, 'FILES');
  const optionalFiles = injectedConstant(sw, 'OPTIONAL_FILES');
  const groups = injectedConstant(sw, 'OPTIONAL_GROUPS');
  const hashes = injectedConstant(sw, 'HASHES');
  const decodedHashes = injectedConstant(sw, 'DECODED_HASHES');

  assert.ok(files.includes('index.html'));
  assert.ok(files.includes('licenses/third-party-notices.txt'));
  assert.ok(files.some((file) => /^assets\/index-[^/]+\.js$/.test(file)));
  assert.ok(files.some((file) => /^assets\/index-[^/]+\.css$/.test(file)));
  assert.ok(files.some((file) => /^assets\/output-[^/]+\.js$/.test(file)));
  assert.equal(files.some((file) => /traineddata|tesseract-core-lstm|GowunDodum|worker\.min|fontkit|pako-|^assets\/es-/.test(file)), false);

  const findOptional = (pattern) => optionalFiles.find((file) => pattern.test(file));
  assert.ok(findOptional(/kor\.traineddata-/));
  assert.ok(findOptional(/eng\.traineddata-/));
  assert.ok(findOptional(/tesseract-core-lstm/));
  assert.ok(findOptional(/worker\.min-/));
  assert.ok(findOptional(/GowunDodum/));
  assert.ok(findOptional(/fontkit\.es-/));
  assert.ok(findOptional(/^assets\/es-/));
  assert.ok(findOptional(/pako-/));

  assert.ok(groups['ocr-kor'].some((file) => /kor\.traineddata-/.test(file)));
  assert.ok(groups['ocr-kor'].some((file) => /tesseract-core-lstm/.test(file)));
  assert.ok(groups['ocr-kor'].some((file) => /worker\.min-/.test(file)));
  assert.equal(groups['ocr-kor'].some((file) => /eng\.traineddata-|GowunDodum|fontkit/.test(file)), false);
  assert.ok(groups['ocr-eng'].some((file) => /eng\.traineddata-/.test(file)));
  assert.equal(groups['ocr-eng'].some((file) => /kor\.traineddata-/.test(file)), false);
  assert.ok(groups['pdf-searchable'].some((file) => /GowunDodum/.test(file)));
  assert.ok(groups['pdf-searchable'].some((file) => /fontkit\.es-/.test(file)));
  assert.ok(groups['pdf-searchable'].some((file) => /^assets\/es-/.test(file)));
  assert.ok(groups['pdf-searchable'].some((file) => /pako-/.test(file)));
  assert.equal(groups['pdf-searchable'].some((file) => /traineddata|tesseract-core|worker\.min/.test(file)), false);

  for (const file of [...files, ...optionalFiles]) assert.match(hashes[file] ?? '', /^[0-9a-f]{64}$/, `${file} should have a hash`);
  assert.match(decodedHashes[findOptional(/kor\.traineddata-/)] ?? '', /^[0-9a-f]{64}$/);
  assert.match(decodedHashes[findOptional(/eng\.traineddata-/)] ?? '', /^[0-9a-f]{64}$/);
  assert.equal(decodedHashes[findOptional(/GowunDodum/)] ?? null, null);

  const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSource, /기본 오프라인 준비됨/);

  const entryChunk = readdirSync(new URL('../dist/assets', import.meta.url)).find((file) => /^index-[^/]+\.js$/.test(file));
  const entrySource = readFileSync(new URL(`../dist/assets/${entryChunk}`, import.meta.url), 'utf8');
  assert.match(entrySource, /선택한 언어 모델 오프라인으로 준비/);
  assert.match(entrySource, /검색 가능한 PDF 오프라인으로 준비/);
});

test('optional resource status text describes language and searchable PDF preparation separately', () => {
  assert.deepEqual(ocrResourceGroups('kor'), ['ocr-kor']);
  assert.deepEqual(ocrResourceGroups('eng'), ['ocr-eng']);
  assert.deepEqual(ocrResourceGroups('kor+eng'), ['ocr-kor', 'ocr-eng']);
  assert.deepEqual(ocrResourceGroups('jpn'), []);

  assert.equal(describeOcrResourceStatus('kor', 'ready', true), '한국어 인식 모델을 오프라인으로 사용할 수 있어요.');
  assert.equal(describeOcrResourceStatus('eng', 'missing', true), '영어 인식 모델을 아직 내려받지 않았어요.');
  assert.equal(describeOcrResourceStatus('kor+eng', 'missing', false), '한국어 + 영어 인식 모델이 아직 없어요. 네트워크에 연결한 뒤 오프라인으로 준비해 주세요.');
  assert.match(describeOcrResourceStatus('kor', 'preparing', true), /내려받는 중/);
  assert.match(describeOcrResourceStatus('kor', 'error', true), /준비하지 못했어요/);
  assert.match(describeOcrResourceStatus('kor', 'unavailable', true), /사용할 수 없어요/);

  assert.equal(describePdfResourceStatus('ready', true, true), '검색 가능한 PDF를 만들 글꼴을 오프라인으로 사용할 수 있어요.');
  assert.equal(describePdfResourceStatus('missing', true, true), '검색 가능한 PDF 글꼴을 아직 내려받지 않았어요.');
  assert.equal(describePdfResourceStatus('missing', false, true), '검색 가능한 PDF 글꼴이 아직 없어요. 네트워크에 연결한 뒤 오프라인으로 준비해 주세요.');
  assert.match(describePdfResourceStatus('missing', true, false), /아직 인식된 텍스트가 없어요/);
  assert.match(describePdfResourceStatus('error', true, true), /준비하지 못했어요/);
});

test('service worker install precaches only core files and prepared optional files work offline', async () => {
  const release = makeRelease('rev-a', {
    'index.html': '<html>core-a</html>',
    'assets/index-a.js': 'core-js-a',
  }, optionalContents, optionalGroups);
  const requests = [];
  const online = { value: true };
  const env = createOptionalEnv(release, countingFetch(release, requests, online));

  await env.dispatch('install');
  const optionalCacheName = `skunk-scan:${scope}:optional`;
  assert.deepEqual(requests.map((url) => new URL(url).pathname.replace('/app/', '')).sort(), ['assets/index-a.js', 'index.html']);
  assert.equal(env.store.get(optionalCacheName)?.size ?? 0, 0);

  let messages = await env.sendMessage({ type: 'skunk:optional-resources-status', groups: ['ocr-kor'] });
  assert.equal(messages.at(-1).state, 'missing');
  assert.ok(messages.at(-1).missing.includes('assets/kor.traineddata-test.gz'));

  requests.length = 0;
  messages = await env.sendMessage({ type: 'skunk:prepare-optional-resources', groups: ['ocr-kor'] });
  assert.equal(messages.at(-1).state, 'ready');
  assert.equal(messages.at(-1).completed, 3);
  assert.deepEqual(requests.map((url) => new URL(url).pathname.replace('/app/', '')).sort(), [...optionalGroups['ocr-kor']].sort());

  requests.length = 0;
  messages = await env.sendMessage({ type: 'skunk:optional-resources-status', groups: ['ocr-kor'] });
  assert.equal(messages.at(-1).state, 'ready');
  assert.deepEqual(requests, []);

  online.value = false;
  const response = await env.fetchUrl(`${scope}assets/kor.traineddata-test.gz`);
  assert.equal(await response.text(), 'kor-model');
  await assert.rejects(() => env.fetchUrl(`${scope}assets/eng.traineddata-test.gz`));
});

test('new revision reuses verified optional files without network and rejects corrupted reuse', async () => {
  const coreA = { 'index.html': '<html>a</html>', 'assets/index-a.js': 'js-a' };
  const releaseA = makeRelease('rev-a', coreA, optionalContents, optionalGroups);
  const store = new Map();
  const requestsA = [];
  const envA = createOptionalEnv(releaseA, countingFetch(releaseA, requestsA), store);
  await envA.dispatch('install');
  await envA.dispatch('activate');
  await envA.sendMessage({ type: 'skunk:prepare-optional-resources', groups: ['ocr-kor'] });

  const coreB = { 'index.html': '<html>b</html>', 'assets/index-b.js': 'js-b' };
  const releaseB = makeRelease('rev-b', coreB, optionalContents, optionalGroups);
  const requestsB = [];
  const envB = createOptionalEnv(releaseB, countingFetch(releaseB, requestsB), store);
  await envB.dispatch('install');
  assert.equal(requestsB.some((url) => /traineddata|tesseract-core|worker\.min/.test(url)), false);
  await envB.dispatch('activate');
  assert.equal(store.has(`skunk-scan:${scope}:rev-a`), false);
  assert.equal(store.has(`skunk-scan:${scope}:rev-b`), true);
  requestsB.length = 0;
  const statusB = await envB.sendMessage({ type: 'skunk:optional-resources-status', groups: ['ocr-kor'] });
  assert.equal(statusB.at(-1).state, 'ready');
  assert.deepEqual(requestsB, []);

  const corruptedStore = new Map([
    [`skunk-scan:${scope}:rev-old`, new Map([ [`${scope}assets/kor.traineddata-test.gz`, new Response('corrupted')] ])],
  ]);
  const releaseC = makeRelease('rev-c', coreB, optionalContents, optionalGroups);
  const requestsC = [];
  const envC = createOptionalEnv(releaseC, countingFetch(releaseC, requestsC), corruptedStore);
  await envC.dispatch('install');
  const optionalCacheName = `skunk-scan:${scope}:optional`;
  assert.equal(corruptedStore.get(optionalCacheName)?.has(`${scope}assets/kor.traineddata-test.gz`) ?? false, false);
  assert.equal(requestsC.some((url) => /traineddata/.test(url)), false);
  const prepared = await envC.sendMessage({ type: 'skunk:prepare-optional-resources', groups: ['ocr-kor'] });
  assert.equal(prepared.at(-1).state, 'ready');
  const cached = corruptedStore.get(optionalCacheName).get(`${scope}assets/kor.traineddata-test.gz`);
  assert.equal(await cached.text(), 'kor-model');
});

test('service worker accepts decoded traineddata bytes when the host applies gzip encoding', async () => {
  const release = makeRelease('rev-decoded', {
    'index.html': '<html>d</html>',
    'assets/index-d.js': 'js-d',
  }, optionalContents, { 'ocr-kor': ['assets/kor.traineddata-test.gz'] }, {
    'assets/kor.traineddata-test.gz': sha256('kor-model-raw'),
  });
  const requests = [];
  const env = createOptionalEnv(release, async (request) => {
    const url = requestUrl(request);
    requests.push(url);
    const relative = new URL(url).pathname.replace('/app/', '');
    if (relative === 'assets/kor.traineddata-test.gz') return new Response('kor-model-raw');
    return new Response(release.contents[relative] ?? 'missing', { status: release.contents[relative] === undefined ? 404 : 200 });
  });
  await env.dispatch('install');
  assert.equal(requests.some((url) => /traineddata/.test(url)), false);
  const prepared = await env.sendMessage({ type: 'skunk:prepare-optional-resources', groups: ['ocr-kor'] });
  assert.equal(prepared.at(-1).state, 'ready');
  const response = await env.fetchUrl(`${scope}assets/kor.traineddata-test.gz`);
  assert.equal(await response.text(), 'kor-model-raw');
});
