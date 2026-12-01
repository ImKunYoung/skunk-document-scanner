import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync } from 'fflate';
import { safeName } from '../src/filename.js';

const encoder = new TextEncoder();

test('safeName limits UTF-8 byte length without splitting multi-byte or supplementary characters', () => {
  const korean100 = '가'.repeat(100);
  const safeKorean = safeName(korean100);
  assert.ok(encoder.encode(safeKorean).length <= 200, `expected <= 200 bytes, got ${encoder.encode(safeKorean).length}`);
  assert.equal(safeKorean, '가'.repeat(66));

  const astral = '𠮷'.repeat(60); // 4 bytes each -> 240 bytes
  const safeAstral = safeName(astral);
  assert.ok(encoder.encode(safeAstral).length <= 200);
  assert.equal(safeAstral, '𠮷'.repeat(50));
  assert.ok(!/[\uD800-\uDFFF]/.test(safeAstral.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), 'must not leave lone surrogates');

  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('lpt1.txt'), '_lpt1.txt');
  assert.equal(safeName('   ...  '), '스캔 문서');
});

test('jpg zip entry names and download filename stay within 255 UTF-8 bytes and preserve page order', () => {
  const basename = safeName('가'.repeat(100));
  const zipFilename = `${basename}.zip`;
  assert.ok(encoder.encode(zipFilename).length <= 255, `zip filename too long: ${encoder.encode(zipFilename).length} bytes`);

  const entriesInput = {};
  for (let i = 0; i < 3; i++) {
    const number = String(i + 1).padStart(3, '0');
    entriesInput[`${basename}-${number}.jpg`] = new Uint8Array([i + 1]);
  }
  const zipped = zipSync(entriesInput, { level: 0 });
  const entries = unzipSync(zipped);
  const names = Object.keys(entries);
  assert.equal(names.length, 3);

  const expectedBase = '가'.repeat(66);
  assert.deepEqual(names, [
    `${expectedBase}-001.jpg`,
    `${expectedBase}-002.jpg`,
    `${expectedBase}-003.jpg`,
  ]);

  for (const name of names) {
    assert.ok(encoder.encode(name).length <= 255, `entry name too long: ${encoder.encode(name).length} bytes`);
  }

  assert.deepEqual(Array.from(entries[names[0]]), [1]);
  assert.deepEqual(Array.from(entries[names[1]]), [2]);
  assert.deepEqual(Array.from(entries[names[2]]), [3]);
});
