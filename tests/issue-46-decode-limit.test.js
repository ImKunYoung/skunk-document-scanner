import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePlan, orientedSize, readImageHeader } from '../src/vision.js';

const MAX_SIDE = 4096;
const MAX_PIXELS = 8 * 1024 * 1024;

function jpeg(width, height, orientation = 0) {
  const sof = Uint8Array.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    height >> 8, height & 0xff,
    width >> 8, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
  if (!orientation) return Uint8Array.from([0xff, 0xd8, ...sof, 0xff, 0xd9]);
  const exif = Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
    orientation, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  return Uint8Array.from([0xff, 0xd8, ...exif, ...sof, 0xff, 0xd9]);
}

function png(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  bytes[16] = width >>> 24;
  bytes[17] = width >>> 16;
  bytes[18] = width >>> 8;
  bytes[19] = width;
  bytes[20] = height >>> 24;
  bytes[21] = height >>> 16;
  bytes[22] = height >>> 8;
  bytes[23] = height;
  return bytes;
}

function webp(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([
    0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    0x56, 0x50, 0x38, 0x58, 0x0a, 0x00, 0x00, 0x00,
  ]);
  const canvasWidth = width - 1;
  const canvasHeight = height - 1;
  bytes[24] = canvasWidth;
  bytes[25] = canvasWidth >> 8;
  bytes[26] = canvasWidth >> 16;
  bytes[27] = canvasHeight;
  bytes[28] = canvasHeight >> 8;
  bytes[29] = canvasHeight >> 16;
  return bytes;
}

test('JPEG SOF dimensions and EXIF orientation', () => {
  const turned = readImageHeader(jpeg(120, 80, 6));
  assert.deepEqual(turned, { width: 120, height: 80, orientation: 6 });
  assert.deepEqual(orientedSize(turned.width, turned.height, turned.orientation), { width: 80, height: 120 });
  const upright = readImageHeader(jpeg(120, 80, 1));
  assert.equal(upright.orientation, 1);
  assert.deepEqual(orientedSize(upright.width, upright.height, upright.orientation), { width: 120, height: 80 });
});

test('PNG IHDR dimensions', () => {
  assert.deepEqual(readImageHeader(png(640, 480)), { width: 640, height: 480, orientation: 1 });
});

test('8000x6000 plans a resize inside the source budget', () => {
  const plan = decodePlan(readImageHeader(png(8000, 6000)));
  assert.equal(plan.mode, 'resize');
  assert.ok(Math.max(plan.width, plan.height) <= MAX_SIDE);
  assert.ok(plan.width * plan.height <= MAX_PIXELS);
  assert.ok(plan.width >= 1 && plan.height >= 1);
});

test('a small buffer with a 20000x20000 header refuses', () => {
  const bytes = jpeg(20000, 20000);
  assert.ok(bytes.byteLength < 1024);
  assert.equal(decodePlan(readImageHeader(bytes)).mode, 'refuse');
});

test('a 10MB buffer with a 100x100 JPEG header plans full', () => {
  const header = jpeg(100, 100);
  const bytes = new Uint8Array(10 * 1024 * 1024);
  bytes.set(header);
  assert.equal(decodePlan(readImageHeader(bytes)).mode, 'full');
});

test('WebP VP8X is read and unknown bytes plan full', () => {
  assert.deepEqual(readImageHeader(webp(320, 240)), { width: 320, height: 240, orientation: 1 });
  const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(readImageHeader(junk), null);
  assert.deepEqual(decodePlan(null), { mode: 'full' });
  assert.deepEqual(decodePlan(readImageHeader(junk)), { mode: 'full' });
});
