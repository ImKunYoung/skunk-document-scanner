import assert from 'node:assert/strict';
import test from 'node:test';
import { describeImportResult, importFileKey, partitionImport, renderImportFailures } from '../src/scanner.js';

function file(name, size, lastModified) {
  return { name, size, lastModified };
}

test('partitionImport skips saved keys and keeps pending order', () => {
  const files = [file('a.jpg', 1, 10), file('b.jpg', 2, 20), file('c.jpg', 3, 30)];
  const savedKeys = new Set([importFileKey(files[1])]);
  const { pending, skipped } = partitionImport(files, savedKeys);
  assert.deepEqual(pending.map((item) => item.name), ['a.jpg', 'c.jpg']);
  assert.deepEqual(skipped.map((item) => item.name), ['b.jpg']);
});

test('book result states file count and page count separately', () => {
  const text = describeImportResult({
    mode: 'book',
    attempted: 2,
    savedFiles: 2,
    failed: [],
    pageCount: 4,
  });
  assert.match(text, /파일 2/);
  assert.match(text, /페이지 4/);
  assert.equal(text.includes('4개 파일을 저장'), false);
  assert.equal(text.includes('4장 파일'), false);
  assert.equal(text.includes('2장 파일'), false);
});

test('mixed run names the failed file and escapes markup', () => {
  const name = '<img onerror=alert(1)>';
  const reason = '이미지를 열 수 없습니다';
  const text = describeImportResult({
    mode: 'document',
    attempted: 3,
    savedFiles: 2,
    failed: [{ name: 'a.jpg', reason }],
    pageCount: 4,
  });
  assert.match(text, /파일 3개 중 2개/);
  assert.match(text, /페이지 4장/);
  assert.match(text, /a\.jpg — 이미지를 열 수 없습니다/);
  assert.equal(text.includes('4개 파일을 저장'), false);
  const html = renderImportFailures([{ name, reason }]);
  assert.match(html, /&lt;img onerror=alert\(1\)&gt;/);
  assert.equal(html.includes('<img'), false);
  assert.equal(renderImportFailures([]), '');
});

test('zero successes do not claim files were saved', () => {
  const text = describeImportResult({
    mode: 'document',
    attempted: 1,
    savedFiles: 0,
    failed: [{ name: 'bad.png', reason: '이미지 파일만 가져올 수 있어요.' }],
    pageCount: 0,
  });
  assert.equal(/저장했어요/.test(text), false);
  assert.match(text, /bad\.png — 이미지 파일만 가져올 수 있어요\./);
});

test('retry planning keeps only the failed file after a success key is recorded', () => {
  const saved = file('ok.jpg', 10, 1);
  const failed = file('bad.jpg', 11, 2);
  const savedKeys = new Set([importFileKey(saved)]);
  const original = [saved, failed];
  const { pending, skipped } = partitionImport([...original, failed], savedKeys);
  assert.deepEqual(pending, [failed, failed]);
  assert.deepEqual(skipped, [saved]);
  assert.deepEqual(partitionImport(original, savedKeys).pending, [failed]);
});

test('a later failure does not drop an earlier success key', () => {
  const first = file('first.jpg', 4, 40);
  const failed = file('mid.jpg', 5, 50);
  const third = file('last.jpg', 6, 60);
  const savedKeys = new Set([importFileKey(first)]);
  const { pending, skipped } = partitionImport([first, failed, third], savedKeys);
  assert.deepEqual(skipped, [first]);
  assert.deepEqual(pending, [failed, third]);
  assert.equal(savedKeys.has(importFileKey(first)), true);
  assert.equal(savedKeys.has(importFileKey(failed)), false);
});
