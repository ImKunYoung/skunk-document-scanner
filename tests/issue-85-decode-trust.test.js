import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePlan, readImageHeader } from '../src/vision.js';

const MAX_SIDE = 4096;
const MAX_PIXELS = 8 * 1024 * 1024;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function pngCrc(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) bytes[4 + i] = type.charCodeAt(i);
  bytes.set(data, 8);
  view.setUint32(8 + data.length, pngCrc(bytes.subarray(4, 8 + data.length)));
  return bytes;
}

function pngSignature() {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

function ihdrChunk(width, height) {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8;
  data[9] = 2;
  return pngChunk('IHDR', data);
}

function joinBytes(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function pngWithChunks(width, height, chunks) {
  return joinBytes([
    pngSignature(),
    ihdrChunk(width, height),
    ...chunks,
    pngChunk('IDAT', Uint8Array.from([0])),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function pngWithTiff(width, height, tiff) {
  return pngWithChunks(width, height, [pngChunk('eXIf', tiff)]);
}

function tiffLittle(orientation, type = 3, count = 1) {
  return Uint8Array.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, type, 0x00, count, 0x00, 0x00, 0x00,
    orientation, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

function tiffBig(orientation, type = 3, count = 1) {
  return Uint8Array.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, type, 0x00, 0x00, 0x00, count,
    0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

function sofSegment(marker, width, height) {
  return Uint8Array.from([
    0xff, marker, 0x00, 0x0b, 0x08,
    height >> 8, height & 0xff,
    width >> 8, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
}

function exifApp1Little(orientation, type = 3, count = 1) {
  return joinBytes([
    Uint8Array.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]),
    tiffLittle(orientation, type, count),
  ]);
}

function exifApp1BadMagic() {
  const segment = exifApp1Little(6);
  segment[10] = 0x58;
  segment[11] = 0x58;
  return segment;
}

function xmpApp1Segment() {
  const data = new TextEncoder().encode('XMP segment data');
  const segment = new Uint8Array(4 + data.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment[2] = (data.length + 2) >> 8;
  segment[3] = (data.length + 2) & 0xff;
  segment.set(data, 4);
  return segment;
}

function truncatedApp1Segment() {
  return Uint8Array.from([0xff, 0xe1, 0x10, 0x00, 0x45, 0x78]);
}

function jpegBytes(segments) {
  return joinBytes([Uint8Array.from([0xff, 0xd8]), ...segments]);
}

function webpVp8x(width, height) {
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

function webpWithChunkType(typeBytes) {
  const bytes = new Uint8Array(30);
  bytes.set([
    0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  bytes.set(typeBytes, 12);
  return bytes;
}

function assertResizeWithinBudget(plan) {
  assert.equal(plan.mode, 'resize');
  assert.ok(Math.max(plan.width, plan.height) <= MAX_SIDE);
  assert.ok(plan.width * plan.height <= MAX_PIXELS);
}

test('PNG probe ending exactly after IHDR is not trusted for resize', () => {
  const bytes = joinBytes([pngSignature(), ihdrChunk(8000, 6000)]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('PNG probe ending inside the next chunk header is not trusted for resize', () => {
  const bytes = joinBytes([pngSignature(), ihdrChunk(8000, 6000), Uint8Array.from([0x00, 0x00, 0x00])]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('PNG eXIf with bad TIFF magic is not trusted for resize', () => {
  const tiff = tiffLittle(3);
  tiff[0] = 0x58;
  tiff[1] = 0x58;
  const info = readImageHeader(pngWithTiff(8000, 6000, tiff));
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('PNG eXIf with an unreadable orientation entry is not trusted for resize', () => {
  for (const tiff of [tiffLittle(3, 4, 1), tiffLittle(3, 3, 2), tiffLittle(9)]) {
    const info = readImageHeader(pngWithTiff(8000, 6000, tiff));
    assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
    assert.deepEqual(decodePlan(info), { mode: 'full' });
  }
});

test('PNG big-endian eXIf orientation 6 is read but not trusted for resize', () => {
  const info = readImageHeader(pngWithTiff(8000, 6000, tiffBig(6)));
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 6, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('PNG big-endian eXIf orientation 3 keeps the resize plan', () => {
  const info = readImageHeader(pngWithTiff(8000, 6000, tiffBig(3)));
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 3 });
  assertResizeWithinBudget(decodePlan(info));
});

test('JPEG segment truncated after SOF is not trusted for resize', () => {
  const bytes = jpegBytes([sofSegment(0xc0, 8000, 6000), truncatedApp1Segment()]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('JPEG unreadable EXIF orientation is not trusted for resize', () => {
  for (const segment of [exifApp1Little(6, 4, 1), exifApp1BadMagic()]) {
    const bytes = jpegBytes([segment, sofSegment(0xc0, 8000, 6000), Uint8Array.from([0xff, 0xd9])]);
    const info = readImageHeader(bytes);
    assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
    assert.deepEqual(decodePlan(info), { mode: 'full' });
  }
});

test('JPEG APP1 without an EXIF signature does not block trust', () => {
  const bytes = jpegBytes([xmpApp1Segment(), sofSegment(0xc0, 8000, 6000), Uint8Array.from([0xff, 0xd9])]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1 });
  assertResizeWithinBudget(decodePlan(info));
});

test('JPEG SOF1 and SOF2 dimensions are read', () => {
  for (const marker of [0xc1, 0xc2]) {
    const bytes = jpegBytes([sofSegment(marker, 640, 480), Uint8Array.from([0xff, 0xd9])]);
    assert.deepEqual(readImageHeader(bytes), { width: 640, height: 480, orientation: 1 });
  }
});

test('JPEG scan reaching SOS without EXIF is trusted for resize', () => {
  const sos = Uint8Array.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  const bytes = jpegBytes([sofSegment(0xc0, 8000, 6000), sos]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1 });
  assertResizeWithinBudget(decodePlan(info));
});

test('JPEG valid EXIF orientation followed by a truncated segment keeps resize', () => {
  const bytes = jpegBytes([exifApp1Little(6), sofSegment(0xc0, 8000, 6000), truncatedApp1Segment()]);
  const info = readImageHeader(bytes);
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 6 });
  assert.deepEqual(decodePlan(info), { mode: 'resize', width: 2508, height: 3344 });
});

test('WebP VP8X is not trusted for resize', () => {
  const info = readImageHeader(webpVp8x(8000, 6000));
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('oversized WebP VP8X is refused', () => {
  assert.equal(decodePlan(readImageHeader(webpVp8x(20000, 20000))).mode, 'refuse');
});

test('WebP VP8 and VP8L headers plan a full decode', () => {
  for (const typeBytes of [[0x56, 0x50, 0x38, 0x20], [0x56, 0x50, 0x38, 0x4c]]) {
    const bytes = webpWithChunkType(Uint8Array.from(typeBytes));
    assert.equal(readImageHeader(bytes), null);
    assert.deepEqual(decodePlan(readImageHeader(bytes)), { mode: 'full' });
  }
});
