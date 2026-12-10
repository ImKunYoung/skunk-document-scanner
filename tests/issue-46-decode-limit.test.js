import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeImage, decodePlan, orientedSize, readImageHeader } from '../src/vision.js';

const MAX_SIDE = 4096;
const MAX_PIXELS = 8 * 1024 * 1024;

function sof(width, height) {
  return Uint8Array.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    height >> 8, height & 0xff,
    width >> 8, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]);
}

function jpeg(width, height, orientation = 0) {
  if (!orientation) return Uint8Array.from([0xff, 0xd8, ...sof(width, height), 0xff, 0xd9]);
  const exif = Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
    orientation, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  return Uint8Array.from([0xff, 0xd8, ...exif, ...sof(width, height), 0xff, 0xd9]);
}

function jpegBigEndian(width, height, orientation) {
  const exif = Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01,
    0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  return Uint8Array.from([0xff, 0xd8, ...exif, ...sof(width, height), 0xff, 0xd9]);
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

function ihdrChunk(width, height) {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8;
  data[9] = 2;
  return pngChunk('IHDR', data);
}

function pngSignature() {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

function tiffWithOrientation(orientation) {
  return Uint8Array.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00,
    orientation, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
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

function pngWithOrientation(width, height, orientation) {
  return joinBytes([
    pngSignature(),
    ihdrChunk(width, height),
    pngChunk('eXIf', tiffWithOrientation(orientation)),
    pngChunk('IDAT', Uint8Array.from([0])),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function pngWithTruncatedChunk(width, height) {
  return joinBytes([
    pngSignature(),
    ihdrChunk(width, height),
    Uint8Array.from([0x00, 0x01, 0x86, 0xa0, 0x69, 0x54, 0x58, 0x74]),
  ]);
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

function fakeBitmap(width, height) {
  return {
    width,
    height,
    closed: false,
    close() { this.closed = true; },
  };
}

function fakeBlob(bytes) {
  return {
    type: 'image/png',
    sliceCalls: [],
    fullReads: 0,
    slice(start, end) {
      this.sliceCalls.push([start, end]);
      const part = bytes.subarray(start, end).slice();
      return { arrayBuffer: async () => part.buffer };
    },
    async arrayBuffer() {
      this.fullReads += 1;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

async function withCreateImageBitmap(stub, run) {
  const previous = globalThis.createImageBitmap;
  if (stub === undefined) delete globalThis.createImageBitmap;
  else globalThis.createImageBitmap = stub;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previous;
  }
}

async function withImageFallback(run) {
  const previousImage = globalThis.Image;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  const seen = { urlFor: undefined, revoked: undefined };
  globalThis.Image = class FakeImage {
    set src(value) {
      this.url = value;
      this.onload?.();
    }
    get src() { return this.url; }
  };
  URL.createObjectURL = (value) => { seen.urlFor = value; return 'blob:fake'; };
  URL.revokeObjectURL = (value) => { seen.revoked = value; };
  try {
    return await run(seen);
  } finally {
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
  }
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

test('PNG eXIf axis-swapping orientations are read but not trusted for resize', () => {
  for (const orientation of [5, 6, 7, 8]) {
    const info = readImageHeader(pngWithOrientation(8000, 6000, orientation));
    assert.deepEqual(info, { width: 8000, height: 6000, orientation, orientationTrusted: false });
    assert.deepEqual(decodePlan(info), { mode: 'full' });
  }
  assert.equal(decodePlan(readImageHeader(pngWithOrientation(20000, 20000, 6))).mode, 'refuse');
});

test('PNG eXIf non-swapping orientations keep the resize plan', () => {
  for (const orientation of [1, 2, 3, 4]) {
    const info = readImageHeader(pngWithOrientation(8000, 6000, orientation));
    assert.deepEqual(info, { width: 8000, height: 6000, orientation });
    const plan = decodePlan(info);
    assert.equal(plan.mode, 'resize');
    assert.ok(Math.max(plan.width, plan.height) <= MAX_SIDE);
    assert.ok(plan.width * plan.height <= MAX_PIXELS);
  }
});

test('PNG with a chunk truncated in the header slice is not trusted for resize', () => {
  const info = readImageHeader(pngWithTruncatedChunk(8000, 6000));
  assert.deepEqual(info, { width: 8000, height: 6000, orientation: 1, orientationTrusted: false });
  assert.deepEqual(decodePlan(info), { mode: 'full' });
});

test('decodeImage does not resize a PNG with axis-swapping eXIf orientation', async () => {
  const blob = fakeBlob(pngWithOrientation(8000, 6000, 6));
  const bitmap = fakeBitmap(6000, 8000);
  const calls = [];
  const result = await withCreateImageBitmap(async (...args) => {
    calls.push(args);
    return bitmap;
  }, () => decodeImage(blob));
  assert.equal(result, bitmap);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], { imageOrientation: 'from-image' });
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

test('a rotated 8000x6000 JPEG plans a resize with swapped dimensions', () => {
  assert.deepEqual(decodePlan(readImageHeader(jpeg(8000, 6000, 6))), { mode: 'resize', width: 2508, height: 3344 });
});

test('big-endian EXIF orientation is read', () => {
  assert.deepEqual(readImageHeader(jpegBigEndian(120, 80, 8)), { width: 120, height: 80, orientation: 8 });
  assert.deepEqual(decodePlan(readImageHeader(jpegBigEndian(8000, 6000, 6))), { mode: 'resize', width: 2508, height: 3344 });
});

test('refuse limits are exclusive', () => {
  assert.equal(decodePlan(readImageHeader(png(16384, 100))).mode, 'resize');
  assert.equal(decodePlan(readImageHeader(png(16384, 3072))).mode, 'resize');
  assert.equal(decodePlan(readImageHeader(png(16385, 100))).mode, 'refuse');
  assert.equal(decodePlan(readImageHeader(png(16384, 3073))).mode, 'refuse');
});

test('a truncated header plans full', () => {
  assert.equal(readImageHeader(jpeg(8000, 6000, 6).subarray(0, 20)), null);
  assert.equal(readImageHeader(jpeg(8000, 6000).subarray(0, 8)), null);
  assert.deepEqual(decodePlan(readImageHeader(jpeg(8000, 6000).subarray(0, 8))), { mode: 'full' });
});

test('decodeImage reads only the header slice and returns a matching resize', async () => {
  const bytes = new Uint8Array(300 * 1024);
  bytes.set(png(8000, 6000));
  const blob = fakeBlob(bytes);
  const bitmap = fakeBitmap(3344, 2508);
  const calls = [];
  const result = await withCreateImageBitmap(async (...args) => {
    calls.push(args);
    return bitmap;
  }, () => decodeImage(blob));
  assert.equal(result, bitmap);
  assert.deepEqual(blob.sliceCalls, [[0, 256 * 1024]]);
  assert.equal(blob.fullReads, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], blob);
  assert.deepEqual(calls[0][1], {
    imageOrientation: 'from-image',
    resizeWidth: 3344,
    resizeHeight: 2508,
    resizeQuality: 'high',
  });
});

test('decodeImage falls back to a full decode when resize rejects', async () => {
  const blob = fakeBlob(png(4032, 3024));
  const bitmap = fakeBitmap(4032, 3024);
  const calls = [];
  const result = await withCreateImageBitmap(async (...args) => {
    calls.push(args);
    if (args[1]?.resizeWidth) throw new Error('resize unsupported');
    return bitmap;
  }, () => decodeImage(blob));
  assert.equal(result, bitmap);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][1], { imageOrientation: 'from-image' });
});

test('decodeImage falls back to a full decode when resize returns swapped dimensions', async () => {
  const blob = fakeBlob(jpeg(8000, 6000, 6));
  const swapped = fakeBitmap(3344, 2508);
  const bitmap = fakeBitmap(6000, 8000);
  const calls = [];
  const result = await withCreateImageBitmap(async (...args) => {
    calls.push(args);
    return args[1]?.resizeWidth ? swapped : bitmap;
  }, () => decodeImage(blob));
  assert.equal(result, bitmap);
  assert.equal(swapped.closed, true);
  assert.equal(calls.length, 2);
});

test('decodeImage falls back to an img decode without createImageBitmap', async () => {
  const blob = fakeBlob(png(8000, 6000));
  const result = await withImageFallback(async (seen) => {
    const image = await withCreateImageBitmap(undefined, () => decodeImage(blob));
    assert.equal(seen.urlFor, blob);
    assert.equal(seen.revoked, 'blob:fake');
    return image;
  });
  assert.equal(result.url, 'blob:fake');
  assert.deepEqual(blob.sliceCalls, [[0, 256 * 1024]]);
  assert.equal(blob.fullReads, 0);
});

test('decodeImage refuses an oversized header without decoding', async () => {
  const blob = fakeBlob(png(20000, 20000));
  let calls = 0;
  await withCreateImageBitmap(async () => {
    calls += 1;
    return fakeBitmap(20000, 20000);
  }, async () => {
    await assert.rejects(() => decodeImage(blob), /너무 커서 안전하게 열 수 없어요/);
  });
  assert.equal(calls, 0);
  assert.deepEqual(blob.sliceCalls, [[0, 256 * 1024]]);
  assert.equal(blob.fullReads, 0);
});
