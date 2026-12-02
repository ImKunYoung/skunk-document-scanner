import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'vite';

const workers = [];
let nextWorkerShouldFailRecognize = false;

globalThis.Worker = class MockWorker {
  constructor() {
    this.actions = [];
    this.terminated = false;
    workers.push(this);
  }
  postMessage({ jobId, action }) {
    this.actions.push(action);
    queueMicrotask(() => {
      if (action === 'recognize' && nextWorkerShouldFailRecognize) {
        this.onmessage?.({ data: { jobId, status: 'reject', data: 'mock recognize error' } });
        return;
      }
      const data = action === 'recognize'
        ? { text: 'hello', blocks: [{ paragraphs: [{ lines: [{ text: 'hello', bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } }] }] }] }
        : {};
      this.onmessage?.({ data: { jobId, status: 'resolve', data } });
    });
  }
  terminate() {
    this.terminated = true;
  }
};

globalThis.fetch = async () => ({
  ok: true,
  arrayBuffer: async () => new ArrayBuffer(8),
});

const tmpDir = mkdtempSync(path.join(tmpdir(), 'ocr-reuse-'));
test.after(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

await build({
  build: { outDir: tmpDir, emptyOutDir: true },
  logLevel: 'silent',
});

const assetsDir = path.join(tmpDir, 'assets');
const outputFile = readdirSync(assetsDir).find((name) => /^output-.*\.js$/.test(name));
assert.ok(outputFile, 'Expected built output-*.js in temp build assets');
const mod = await import(pathToFileURL(path.join(assetsDir, outputFile)).href);
const recognizePages = mod.recognizePages ?? Object.values(mod).find((fn) => typeof fn === 'function' && fn.length === 4);
assert.ok(recognizePages, 'Expected recognizePages export');

const fakeImage = { arrayBuffer: async () => new ArrayBuffer(4) };

test('reuses initialized worker and model for consecutive same-language OCR runs', async () => {
  workers.length = 0;
  nextWorkerShouldFailRecognize = false;

  const first = await recognizePages([fakeImage], 'eng');
  assert.equal(first[0].text, 'hello');
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].actions, ['load', 'loadLanguage', 'initialize', 'recognize']);
  assert.equal(workers[0].terminated, false);

  const second = await recognizePages([fakeImage], 'eng');
  assert.equal(second[0].text, 'hello');
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].actions, ['load', 'loadLanguage', 'initialize', 'recognize', 'recognize']);
  assert.equal(workers[0].terminated, false);
});

test('terminates previous worker when language changes', async () => {
  const prevWorker = workers[0];
  workers.length = 0;
  nextWorkerShouldFailRecognize = false;

  await recognizePages([fakeImage], 'kor');
  assert.equal(prevWorker.terminated, true);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
  assert.deepEqual(workers[0].actions, ['load', 'loadLanguage', 'initialize', 'recognize']);
});

test('terminates worker on error and does not reuse it', async () => {
  workers.length = 0;

  nextWorkerShouldFailRecognize = true;
  await assert.rejects(() => recognizePages([fakeImage], 'kor'), /mock recognize error/);
  assert.equal(workers.length, 0);

  nextWorkerShouldFailRecognize = false;
  await recognizePages([fakeImage], 'kor');
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].actions, ['load', 'loadLanguage', 'initialize', 'recognize']);
});

test('terminates reused worker when progress callback throws', async () => {
  const reusedWorker = workers[0];
  workers.length = 0;
  nextWorkerShouldFailRecognize = false;

  await assert.rejects(
    () => recognizePages([fakeImage], 'kor', (value) => {
      if (value >= 0.2) throw new Error('progress callback error');
    }),
    /progress callback error/,
  );
  assert.equal(reusedWorker.terminated, true);
  assert.equal(workers.length, 0);

  await recognizePages([fakeImage], 'kor');
  assert.equal(workers.length, 1);
  assert.deepEqual(workers[0].actions, ['load', 'loadLanguage', 'initialize', 'recognize']);
});
