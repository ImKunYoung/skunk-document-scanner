import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareShareFile } from '../src/actions.js';

test('prepareShareFile normalizes text/plain;charset=utf-8 to text/plain and preserves UTF-8', async () => {
  const koreanText = '안녕하세요, 스컹크 문서 스캐너입니다.';
  const blob = new Blob([koreanText], { type: 'text/plain;charset=utf-8' });
  const file = prepareShareFile(blob, 'scan.txt');
  assert.ok(file instanceof File);
  assert.equal(file.name, 'scan.txt');
  assert.equal(file.type, 'text/plain');
  assert.equal(await file.text(), koreanText);
});

test('prepareShareFile allows pdf and image types', () => {
  const pdf = prepareShareFile(new Blob(['%PDF'], { type: 'application/pdf' }), 'scan.pdf');
  assert.equal(pdf?.type, 'application/pdf');

  const jpg = prepareShareFile(new Blob(['img'], { type: 'image/jpeg' }), 'scan.jpg');
  assert.equal(jpg?.type, 'image/jpeg');
});

test('prepareShareFile rejects application/zip and unsupported types', () => {
  const zip = prepareShareFile(new Blob(['PK'], { type: 'application/zip' }), 'scan.zip');
  assert.equal(zip, null);

  const unknown = prepareShareFile(new Blob(['data'], { type: 'application/octet-stream' }), 'scan.bin');
  assert.equal(unknown, null);
});
