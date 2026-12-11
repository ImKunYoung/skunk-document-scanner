const WHITE = '#fff';
const ANALYSIS_SIDE = 224;
const GUTTER_SIDE = 400;
const MAX_SOURCE_SIDE = 4096;
const MAX_PAGE_SIDE = 3072;
const MAX_PIXELS = 8 * 1024 * 1024;
const REFUSE_SIDE = 16384;
const REFUSE_PIXELS = 48 * 1024 * 1024;
const HEADER_BYTES = 256 * 1024;
const TOO_LARGE = '이 사진은 너무 커서 안전하게 열 수 없어요. 더 작은 JPG나 PNG로 저장한 뒤 다시 가져와 주세요.';
const EDITOR_TOO_LARGE = '기존에 저장된 원본 사진이 너무 커서 이 기기에서 다시 편집할 수 없어요. 이미 보정되어 저장된 페이지의 문자 인식과 PDF·JPG·TXT 내보내기는 계속 사용할 수 있어요.';
const CROP_ERROR = '문서 영역이 올바르지 않습니다. 네 모서리를 왼쪽 위부터 시계 방향으로, 서로 겹치지 않게 맞춰 주세요.';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const luma = (r, g, b) => (77 * r + 150 * g + 29 * b) >> 8;
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function dimensions(source) {
  if (!source) return [0, 0];
  // A video or <img> that has not loaded can still have CSS/attribute sizes.
  if ('videoWidth' in source) return [source.videoWidth, source.videoHeight];
  if ('naturalWidth' in source) return [source.naturalWidth, source.naturalHeight];
  return [source.width, source.height];
}

function fit(width, height, maxSide, maxPixels = Infinity) {
  const scale = Math.min(1, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  const fittedWidth = Math.max(1, Math.round(width * scale));
  const fittedHeight = Math.max(1, Math.round(height * scale));
  if (fittedWidth * fittedHeight <= maxPixels) return [fittedWidth, fittedHeight];
  const shrink = Math.sqrt(maxPixels / (fittedWidth * fittedHeight));
  let shrunkWidth = Math.max(1, Math.floor(fittedWidth * shrink));
  let shrunkHeight = Math.max(1, Math.floor(fittedHeight * shrink));
  const aspectRatio = width / height;
  while (shrunkWidth * shrunkHeight > maxPixels) {
    if (shrunkWidth === 1 && shrunkHeight === 1) break;
    const reduceWidth = shrunkWidth === 1 ? false
      : shrunkHeight === 1 ? true
        : Math.abs((shrunkWidth - 1) / shrunkHeight - aspectRatio) <= Math.abs(shrunkWidth / (shrunkHeight - 1) - aspectRatio);
    if (reduceWidth) shrunkWidth -= 1;
    else shrunkHeight -= 1;
  }
  return [shrunkWidth, shrunkHeight];
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function drawSource(source, canvas, readPixels = false) {
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: readPixels });
  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx;
}

function u16(bytes, offset, little) {
  return little ? bytes[offset] | (bytes[offset + 1] << 8) : (bytes[offset] << 8) | bytes[offset + 1];
}

function u32(bytes, offset, little) {
  const value = little
    ? bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)
    : (bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
  return value >>> 0;
}

function tiffOrientation(bytes, tiff, end) {
  if (end - tiff < 8) return 0;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if ((!little && !big) || tiff + 8 > end || u16(bytes, tiff + 2, little) !== 0x2a) return 0;
  const ifd = tiff + u32(bytes, tiff + 4, little);
  if (ifd < tiff + 8 || ifd + 2 > end) return 0;
  const count = u16(bytes, ifd, little);
  let pos = ifd + 2;
  for (let i = 0; i < count; i += 1) {
    if (pos + 12 > end) return 0;
    if (u16(bytes, pos, little) === 0x0112) {
      const type = u16(bytes, pos + 2, little);
      const n = u32(bytes, pos + 4, little);
      if (type !== 3 || n !== 1) return 0;
      const value = u16(bytes, pos + 8, little);
      return value >= 1 && value <= 8 ? value : 0;
    }
    pos += 12;
  }
  return 0;
}

function hasExifSignature(bytes, start, length) {
  return length >= 6 && bytes[start] === 0x45 && bytes[start + 1] === 0x78 && bytes[start + 2] === 0x69 &&
    bytes[start + 3] === 0x66 && bytes[start + 4] === 0 && bytes[start + 5] === 0;
}

function exifOrientation(bytes, start, length) {
  if (length < 14) return 0;
  if (!hasExifSignature(bytes, start, length)) return 0;
  return tiffOrientation(bytes, start + 6, start + length);
}

function readJpegHeader(bytes) {
  let offset = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let sawOrientation = false;
  let found = false;
  let sawUnreadableExif = false;
  let reachedEnd = false;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9) {
      reachedEnd = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = u16(bytes, offset, false);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker === 0xe1 && !sawOrientation) {
      const value = exifOrientation(bytes, offset + 2, length - 2);
      if (value) {
        orientation = value;
        sawOrientation = true;
      } else if (length - 2 < 6 || hasExifSignature(bytes, offset + 2, length - 2)) {
        sawUnreadableExif = true;
      }
    } else if (!found && (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && length >= 7) {
      height = u16(bytes, offset + 3, false);
      width = u16(bytes, offset + 5, false);
      found = width > 0 && height > 0;
    }
    if (marker === 0xda) {
      reachedEnd = true;
      break;
    }
    offset += length;
  }
  if (!found) return null;
  const info = { width, height, orientation };
  if (sawUnreadableExif || (!sawOrientation && !reachedEnd)) info.orientationTrusted = false;
  return info;
}

function chunkTypeIs(bytes, offset, type) {
  return bytes[offset] === type.charCodeAt(0) && bytes[offset + 1] === type.charCodeAt(1) &&
    bytes[offset + 2] === type.charCodeAt(2) && bytes[offset + 3] === type.charCodeAt(3);
}

function readPngHeader(bytes) {
  if (bytes.length < 24) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null;
  const width = u32(bytes, 16, false);
  const height = u32(bytes, 20, false);
  if (!width || !height) return null;
  let orientation = 1;
  let sawValidExif = false;
  let sawUnreadableExif = false;
  let reachedIdat = false;
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = u32(bytes, offset, false);
    const type = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (chunkTypeIs(bytes, type, 'IDAT')) {
      reachedIdat = true;
      break;
    }
    if (dataEnd + 4 > bytes.length) break;
    if (chunkTypeIs(bytes, type, 'eXIf')) {
      const value = tiffOrientation(bytes, dataStart, dataEnd);
      if (value) {
        orientation = value;
        sawValidExif = true;
      } else {
        sawUnreadableExif = true;
      }
    }
    offset = dataEnd + 4;
  }
  const info = { width, height, orientation };
  if (sawUnreadableExif || orientation >= 5 || !(reachedIdat || sawValidExif)) info.orientationTrusted = false;
  return info;
}

function readWebpHeader(bytes) {
  if (bytes.length < 30) return null;
  if (bytes[12] !== 0x56 || bytes[13] !== 0x50 || bytes[14] !== 0x38 || bytes[15] !== 0x58) return null;
  const size = u32(bytes, 16, true);
  if (size < 10) return null;
  const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
  const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
  if (!width || !height) return null;
  return { width, height, orientation: 1, orientationTrusted: false };
}

export function readImageHeader(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return readJpegHeader(bytes);
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return readPngHeader(bytes);
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return readWebpHeader(bytes);
  return null;
}

export function orientedSize(width, height, orientation) {
  if (orientation >= 5 && orientation <= 8) return { width: height, height: width };
  return { width, height };
}

export function decodePlan(info, { allowOversizedResize = false } = {}) {
  if (!info) return { mode: 'full' };
  const { width, height } = orientedSize(info.width, info.height, info.orientation || 1);
  const side = Math.max(width, height);
  const pixels = width * height;
  if (!(side > 0) || !Number.isFinite(pixels) || side > REFUSE_SIDE || pixels > REFUSE_PIXELS) {
    if (!allowOversizedResize || info.orientationTrusted === false || !(width > 0 && height > 0) || !Number.isFinite(pixels)) {
      return { mode: 'refuse' };
    }
    const [fittedWidth, fittedHeight] = fit(width, height, MAX_SOURCE_SIDE, MAX_PIXELS);
    return { mode: 'resize-only', width: fittedWidth, height: fittedHeight };
  }
  if (info.orientationTrusted === false) return { mode: 'full' };
  if (side > MAX_SOURCE_SIDE || pixels > MAX_PIXELS) {
    const [fittedWidth, fittedHeight] = fit(width, height, MAX_SOURCE_SIDE, MAX_PIXELS);
    return { mode: 'resize', width: fittedWidth, height: fittedHeight };
  }
  return { mode: 'full' };
}

export async function decodeImage(blob, { allowOversizedResize = false } = {}) {
  let plan = { mode: 'full' };
  try {
    const bytes = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
    plan = decodePlan(readImageHeader(bytes), { allowOversizedResize });
  } catch {
  }
  if (plan.mode === 'refuse') throw new Error(allowOversizedResize ? EDITOR_TOO_LARGE : TOO_LARGE);
  if ((plan.mode === 'resize' || plan.mode === 'resize-only') && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, {
        imageOrientation: 'from-image',
        resizeWidth: plan.width,
        resizeHeight: plan.height,
        resizeQuality: 'high',
      });
      if (bitmap.width === plan.width && bitmap.height === plan.height) return bitmap;
      bitmap.close?.();
    } catch {
    }
  }
  if (plan.mode === 'resize-only') throw new Error(EDITOR_TOO_LARGE);
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      // Some browser decoders support additional formats only via <img>.
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => {
        const heif = /^image\/hei[cf](?:-sequence)?$/i.test(blob.type) || /\.hei[cf]$/i.test(blob.name ?? '');
        reject(new Error(heif ? '이 HEIC/HEIF 사진을 열 수 없어요. JPG나 PNG로 변환해 주세요.' :
          '이미지를 열 수 없습니다. 지원하는 이미지 파일인지 확인해 주세요.'));
      };
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function imageCanvas(source, maxSide = 2048) {
  const [width, height] = dimensions(source);
  if (!(width > 0 && height > 0)) throw new Error('이미지가 아직 준비되지 않았습니다.');
  const canvas = makeCanvas(...fit(width, height, clamp(maxSide, 1, MAX_SOURCE_SIDE), MAX_PIXELS));
  drawSource(source, canvas);
  return canvas;
}

export function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.type === 'image/jpeg') resolve(blob);
      else reject(new Error('스캔한 이미지를 JPEG로 저장하지 못했습니다.'));
    }, 'image/jpeg', 0.92);
  });
}

export function fullCorners() {
  return [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
}

let analysisCanvas;
const liveGray = new Uint8Array(ANALYSIS_SIDE ** 2);
const liveSeen = new Uint8Array(liveGray.length);
let liveBookMask;
const liveQueue = new Uint16Array(liveGray.length);
const liveHistogram = new Uint32Array(256);
const rowMin = new Int16Array(ANALYSIS_SIDE);
const rowMax = new Int16Array(ANALYSIS_SIDE);

function percentile(histogram, size, fraction) {
  let remaining = Math.ceil(size * fraction);
  for (let i = 0; i < histogram.length; i++) {
    remaining -= histogram[i];
    if (remaining <= 0) return i;
  }
  return histogram.length - 1;
}

function otsu(histogram, size) {
  let total = 0;
  for (let i = 0; i < 256; i++) total += histogram[i] * i;
  let count = 0;
  let sum = 0;
  let best = -1;
  let threshold = 0;
  for (let i = 0; i < 255; i++) {
    count += histogram[i];
    sum += histogram[i] * i;
    if (!count || count === size) continue;
    const difference = sum * size - total * count;
    const variance = difference * difference / (count * (size - count));
    if (variance > best) {
      best = variance;
      threshold = i;
    }
  }
  return threshold;
}

function polygonArea(points) {
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    twiceArea += a.x * b.y - a.y * b.x;
  }
  return twiceArea / 2;
}

function hullOfComponent(count, width, height) {
  rowMin.fill(width, 0, height);
  rowMax.fill(-1, 0, height);
  for (let i = 0; i < count; i++) {
    const index = liveQueue[i];
    const y = (index / width) | 0;
    const x = index - y * width;
    if (x < rowMin[y]) rowMin[y] = x;
    if (x > rowMax[y]) rowMax[y] = x;
  }
  const points = [];
  for (let y = 0; y < height; y++) {
    if (rowMax[y] < 0) continue;
    points.push({ x: rowMin[y] + 0.5, y: y + 0.5 });
    if (rowMax[y] > rowMin[y]) points.push({ x: rowMax[y] + 0.5, y: y + 0.5 });
  }
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (start, end, step) => {
    const result = [];
    for (let i = start; i !== end; i += step) {
      const point = points[i];
      while (result.length > 1 && cross(result.at(-2), result.at(-1), point) <= 0) result.pop();
      result.push(point);
    }
    result.pop();
    return result;
  };
  return half(0, points.length, 1).concat(half(points.length - 1, -1, -1));
}

function componentQuad(count, width, height, bright, book) {
  const corners = hullOfComponent(count, width, height);
  const hullArea = polygonArea(corners);
  // Remove shallow convex-hull vertices; a rasterized straight edge loses little area.
  while (corners.length > 4) {
    let smallest = Infinity;
    let remove = 0;
    for (let i = 0; i < corners.length; i++) {
      const area = cross(corners[(i + corners.length - 1) % corners.length], corners[i], corners[(i + 1) % corners.length]);
      if (area < smallest) {
        smallest = area;
        remove = i;
      }
    }
    corners.splice(remove, 1);
  }
  const area = polygonArea(corners);
  if (corners.length !== 4 || area < width * height * 0.13 || area < hullArea * 0.87 || count < area * 0.52) return null;
  const grayAt = (x, y) => liveGray[clamp(y | 0, 0, height - 1) * width + clamp(x | 0, 0, width - 1)];
  let votes = 0;
  let signal = 0;
  for (let edge = 0; edge < 4; edge++) {
    const a = corners[edge];
    const b = corners[(edge + 1) % 4];
    const c = corners[(edge + 2) % 4];
    const length = distance(a, b);
    if (a.x < 2 || a.y < 2 || a.x > width - 2 || a.y > height - 2 || length < Math.min(width, height) * 0.18) return null;
    if (cross(a, b, c) < 0.23 * length * distance(b, c)) return null;
    const nx = (a.y - b.y) / length;
    const ny = (b.x - a.x) / length;
    let edgeVotes = 0;
    for (let i = 1; i <= 15; i++) {
      const t = 0.065 + 0.87 * i / 16;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const inner = grayAt(x + nx * 2, y + ny * 2) + grayAt(x + nx * 4, y + ny * 4);
      const outer = grayAt(x - nx * 2, y - ny * 2) + grayAt(x - nx * 4, y - ny * 4);
      const contrast = (inner - outer) * (bright ? 0.5 : -0.5);
      if (contrast >= 12) edgeVotes++;
      signal += clamp(contrast, 0, 72);
    }
    // A single unsupported side is enough to disqualify a shutter candidate.
    if (edgeVotes < 9) return null;
    votes += edgeVotes;
  }
  if (votes < 42) return null;
  let tl = 0;
  for (let i = 1; i < 4; i++) {
    if (corners[i].x + corners[i].y < corners[tl].x + corners[tl].y) tl = i;
  }
  if (book) {
    const a = corners[tl], b = corners[(tl + 1) % 4], c = corners[(tl + 2) % 4], d = corners[(tl + 3) % 4];
    if (distance(a, b) + distance(c, d) < 0.95 * (distance(a, d) + distance(b, c))) return null;
  }
  return {
    score: votes / 60 + signal / (60 * 72) + 0.35 * area / (width * height),
    corners: Array.from({ length: 4 }, (_, i) => {
      const { x, y } = corners[(tl + i) % 4];
      return { x: x / width, y: y / height };
    }),
  };
}

function joinBookGutter(width, height, threshold) {
  const mask = liveBookMask ??= new Uint8Array(liveGray.length);
  const gap = Math.round(width * 0.11);
  const innerLeft = Math.round(width * 0.22);
  const innerRight = width - innerLeft;
  // Merge the bright paper across a narrow central shadow, but still use
  // the original luminance to validate the four outer edges and find the seam.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let previous = -1;
    for (let x = 0; x < width; x++) {
      const above = liveGray[row + x] > threshold;
      mask[row + x] = above ? 1 : 0;
      if (!above) continue;
      if (previous >= innerLeft && x <= innerRight && x - previous > 1 && x - previous <= gap + 1) {
        mask.fill(1, row + previous + 1, row + x);
      }
      previous = x;
    }
  }
  return mask;
}

function scanComponents(width, height, threshold, bright, book) {
  const size = width * height;
  liveSeen.fill(0, 0, size);
  const mask = book && bright ? joinBookGutter(width, height, threshold) : null;
  const qualifies = mask ? index => mask[index] === 1
    : bright ? index => liveGray[index] > threshold : index => liveGray[index] <= threshold;
  let best = null;
  let tail;
  const visit = index => {
    if (!liveSeen[index] && qualifies(index)) {
      liveSeen[index] = 1;
      liveQueue[tail++] = index;
    }
  };
  for (let index = 0; index < size; index++) {
    if (liveSeen[index] || !qualifies(index)) continue;
    tail = 0;
    visit(index);
    for (let head = 0; head < tail; head++) {
      const at = liveQueue[head];
      const x = at % width;
      if (x) visit(at - 1);
      if (x + 1 < width) visit(at + 1);
      if (at >= width) visit(at - width);
      if (at + width < size) visit(at + width);
    }
    if (tail < size * 0.095 || tail > size * 0.93) continue;
    const candidate = componentQuad(tail, width, height, bright, book);
    if (candidate && (!best || candidate.score > best.score)) best = candidate;
  }
  return best;
}

const FINGERPRINT_COLS = 32;
const FINGERPRINT_ROWS = 24;

function fingerprint(width, height, corners) {
  const cells = new Uint8Array(FINGERPRINT_COLS * FINGERPRINT_ROWS);
  const [tl, tr, br, bl] = corners;
  const maxX = width - 1;
  const maxY = height - 1;
  for (let row = 0; row < FINGERPRINT_ROWS; row++) {
    const v0 = 0.03 + 0.94 * row / FINGERPRINT_ROWS;
    const v1 = 0.03 + 0.94 * (row + 1) / FINGERPRINT_ROWS;
    for (let col = 0; col < FINGERPRINT_COLS; col++) {
      const u0 = 0.03 + 0.94 * col / FINGERPRINT_COLS;
      const u1 = 0.03 + 0.94 * (col + 1) / FINGERPRINT_COLS;
      let sum = 0;
      for (let sy = 0; sy < 3; sy++) {
        const v = v0 + (v1 - v0) * (sy + 0.5) / 3;
        const leftX = tl.x + (bl.x - tl.x) * v;
        const leftY = tl.y + (bl.y - tl.y) * v;
        const rightX = tr.x + (br.x - tr.x) * v;
        const rightY = tr.y + (br.y - tr.y) * v;
        for (let sx = 0; sx < 3; sx++) {
          const u = u0 + (u1 - u0) * (sx + 0.5) / 3;
          const fx = clamp((leftX + (rightX - leftX) * u) * maxX, 0, maxX);
          const fy = clamp((leftY + (rightY - leftY) * u) * maxY, 0, maxY);
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const x1 = Math.min(maxX, x0 + 1);
          const y1 = Math.min(maxY, y0 + 1);
          const tx = fx - x0;
          const ty = fy - y0;
          const top = liveGray[y0 * width + x0] * (1 - tx) + liveGray[y0 * width + x1] * tx;
          const bottom = liveGray[y1 * width + x0] * (1 - tx) + liveGray[y1 * width + x1] * tx;
          sum += top * (1 - ty) + bottom * ty;
        }
      }
      cells[row * FINGERPRINT_COLS + col] = Math.round(sum / 9);
    }
  }
  return cells;
}

function normalizeFingerprint(cells) {
  const n = cells.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += cells[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = cells[i] - mean;
    sq += d * d;
  }
  const scale = Math.max(12, Math.sqrt(sq / n));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (cells[i] - mean) / scale;
  return out;
}

function sampleGrid(grid, cols, rows, x, y) {
  const cx = clamp(x, 0, cols - 1);
  const cy = clamp(y, 0, rows - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const top = grid[y0 * cols + x0] * (1 - fx) + grid[y0 * cols + x1] * fx;
  const bottom = grid[y1 * cols + x0] * (1 - fx) + grid[y1 * cols + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

export function sceneDifference(a, b) {
  let drift = 0;
  for (let i = 0; i < 4; i++) {
    drift = Math.max(drift, Math.hypot(a.corners[i].x - b.corners[i].x, a.corners[i].y - b.corners[i].y));
  }
  const n = a.fingerprint.length;
  let light = 0;
  for (let i = 0; i < n; i++) light += Math.abs(a.fingerprint[i] - b.fingerprint[i]);
  light /= n;

  const na = normalizeFingerprint(a.fingerprint);
  const nb = normalizeFingerprint(b.fingerprint);
  const cols = FINGERPRINT_COLS;
  const rows = FINGERPRINT_ROWS;
  const halfCols = cols >> 1;
  const halfRows = rows >> 1;
  const shifts = [-0.6, -0.3, 0, 0.3, 0.6];
  let totalDetail = 0;
  let peak1 = 0;
  let peak2 = 0;

  for (let qy = 0; qy < 2; qy++) {
    const r0 = qy * halfRows;
    const r1 = (qy + 1) * halfRows;
    for (let qx = 0; qx < 2; qx++) {
      const c0 = qx * halfCols;
      const c1 = (qx + 1) * halfCols;
      let bestDx = 0;
      let bestDy = 0;
      let bestSum = Infinity;
      for (const dy of shifts) {
        for (const dx of shifts) {
          let sum = 0;
          for (let r = r0; r < r1; r++) {
            for (let c = c0; c < c1; c++) {
              sum += Math.abs(na[r * cols + c] - sampleGrid(nb, cols, rows, c + dx, r + dy));
            }
          }
          if (sum < bestSum) {
            bestSum = sum;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      totalDetail += bestSum;
      for (let r = r0; r < r1; r++) {
        for (let c = c0; c < c1; c++) {
          const diff = Math.abs(na[r * cols + c] - sampleGrid(nb, cols, rows, c + bestDx, r + bestDy));
          if (diff > peak1) {
            peak2 = peak1;
            peak1 = diff;
          } else if (diff > peak2) {
            peak2 = diff;
          }
        }
      }
    }
  }
  return { drift, light, detail: totalDetail / n, peak: (peak1 + peak2) / 2 };
}

export function detectDocument(source, mode = 'document') {
  const book = mode === 'book';
  const [sourceWidth, sourceHeight] = dimensions(source);
  if (!(sourceWidth > 0 && sourceHeight > 0) || ('videoWidth' in source && source.readyState < 2)) return null;
  const [width, height] = fit(sourceWidth, sourceHeight, ANALYSIS_SIDE);
  if (Math.min(width, height) < 32) return null;
  if (!analysisCanvas) analysisCanvas = makeCanvas(width, height);
  if (analysisCanvas.width !== width) analysisCanvas.width = width;
  if (analysisCanvas.height !== height) analysisCanvas.height = height;
  const pixels = drawSource(source, analysisCanvas, true).getImageData(0, 0, width, height).data;
  const size = width * height;
  liveHistogram.fill(0);
  for (let i = 0, p = 0; i < size; i++, p += 4) {
    const value = luma(pixels[p], pixels[p + 1], pixels[p + 2]);
    liveGray[i] = value;
    liveHistogram[value]++;
  }
  const low = percentile(liveHistogram, size, 0.06);
  const high = percentile(liveHistogram, size, 0.94);
  if (high - low < 23) return null;
  const otsuThreshold = otsu(liveHistogram, size);
  const thresholds = [otsuThreshold];
  for (const fraction of [0.35, 0.65]) {
    const threshold = Math.round(low + (high - low) * fraction);
    if (thresholds.every(previous => Math.abs(previous - threshold) >= 9)) thresholds.push(threshold);
  }
  let best = null;
  for (const threshold of thresholds) {
    for (const bright of [true, false]) {
      const candidate = scanComponents(width, height, threshold, bright, book);
      if (candidate && (!best || candidate.score > best.score)) best = candidate;
    }
    if (best?.score >= 2.04) break;
  }
  return best ? { corners: best.corners, fingerprint: fingerprint(width, height, best.corners) } : null;
}

function cropGeometry(source, corners) {
  const [sourceWidth, sourceHeight] = dimensions(source);
  if (!(sourceWidth > 0 && sourceHeight > 0)) throw new Error('이미지가 아직 준비되지 않았습니다.');
  if (!Array.isArray(corners) || corners.length !== 4) throw new Error(CROP_ERROR);
  for (const point of corners) {
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
      point.x >= 0 && point.y >= 0 && point.x <= 1 && point.y <= 1) continue;
    throw new Error(CROP_ERROR);
  }
  for (let i = 0; i < 4; i++) {
    if (cross(corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]) <= 1e-7) throw new Error(CROP_ERROR);
  }
  if (polygonArea(corners) < 0.0004) throw new Error(CROP_ERROR);
  const scaled = corners.map(({ x, y }) => ({ x: x * sourceWidth, y: y * sourceHeight }));
  const width = (distance(scaled[0], scaled[1]) + distance(scaled[2], scaled[3])) * 0.5;
  const height = (distance(scaled[0], scaled[3]) + distance(scaled[1], scaled[2])) * 0.5;
  if (Math.min(width, height) < 8 || scaled.some((point, i) => distance(point, scaled[(i + 1) % 4]) < 3)) throw new Error(CROP_ERROR);

  const xs = scaled.map((point) => point.x);
  const ys = scaled.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const roiX = clamp(Math.floor(minX) - 1, 0, sourceWidth - 1);
  const roiY = clamp(Math.floor(minY) - 1, 0, sourceHeight - 1);
  const roiRight = clamp(Math.ceil(maxX) + 1, roiX + 1, sourceWidth);
  const roiBottom = clamp(Math.ceil(maxY) + 1, roiY + 1, sourceHeight);
  const roiWidth = roiRight - roiX;
  const roiHeight = roiBottom - roiY;
  const fullFrame = roiX === 0 && roiY === 0 && roiWidth === sourceWidth && roiHeight === sourceHeight;
  const local = fullFrame
    ? corners
    : scaled.map(({ x, y }) => ({ x: (x - roiX) / roiWidth, y: (y - roiY) / roiHeight }));
  const [la, lb, lc, ld] = local;

  const dx1 = lb.x - lc.x;
  const dx2 = ld.x - lc.x;
  const dx3 = la.x - lb.x + lc.x - ld.x;
  const dy1 = lb.y - lc.y;
  const dy2 = ld.y - lc.y;
  const dy3 = la.y - lb.y + lc.y - ld.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  if (!Number.isFinite(g) || !Number.isFinite(h) || Math.min(1 + g, 1 + h, 1 + g + h) < 1e-5) throw new Error(CROP_ERROR);
  return {
    width, height, sourceWidth, sourceHeight,
    roi: { x: roiX, y: roiY, width: roiWidth, height: roiHeight },
    matrix: [lb.x - la.x + g * lb.x, ld.x - la.x + h * ld.x, la.x,
      lb.y - la.y + g * lb.y, ld.y - la.y + h * ld.y, la.y, g, h],
  };
}

function readSource(source, geometry, maxSide) {
  const { roi } = geometry;
  const [width, height] = fit(roi.width, roi.height, maxSide, MAX_PIXELS);
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, roi.x, roi.y, roi.width, roi.height, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  canvas.width = 0;
  return pixels;
}

function putSample(source, output, index, x, y) {
  const { width, height, data } = source;
  x = clamp(x, 0, width - 1);
  y = clamp(y, 0, height - 1);
  const x0 = x | 0;
  const y0 = y | 0;
  const fx = x - x0;
  const fy = y - y0;
  const left = 1 - fx;
  const top = 1 - fy;
  const p = (y0 * width + x0) * 4;
  const right = x0 + 1 < width ? 4 : 0;
  const down = y0 + 1 < height ? width * 4 : 0;
  for (let channel = 0; channel < 3; channel++) {
    const i = p + channel;
    output[index + channel] = (data[i] * left + data[i + right] * fx) * top +
      (data[i + down] * left + data[i + down + right] * fx) * fy;
  }
  output[index + 3] = 255;
}

function rotatedRaster(width, height, turns) {
  const output = new ImageData(turns % 2 ? height : width, turns % 2 ? width : height);
  // Start, x-stride, and y-stride measured in bytes in the output raster.
  if (turns === 1) return [output, (height - 1) * 4, height * 4, -4];
  if (turns === 2) return [output, (width * height - 1) * 4, -4, -width * 4];
  if (turns === 3) return [output, (width - 1) * height * 4, -height * 4, 4];
  return [output, 0, 4, width * 4];
}
function quarterTurns(value) {
  return value === 1 || value === 2 || value === 3 ? value : 0;
}

function rotateImageData(source, turns) {
  if (!turns) return source;
  const [output, start, dx, dy] = rotatedRaster(source.width, source.height, turns);
  const inputPixels = new Uint32Array(source.data.buffer, source.data.byteOffset, source.width * source.height);
  const outputPixels = new Uint32Array(output.data.buffer);
  const step = dx / 4;
  for (let y = 0; y < source.height; y++) {
    let from = y * source.width;
    let to = (start + y * dy) / 4;
    for (let x = 0; x < source.width; x++, to += step) outputPixels[to] = inputPixels[from++];
  }
  return output;
}

function spreadAxis(geometry, spreadTurns) {
  return spreadTurns % 2 ? geometry.height : geometry.width;
}


function rectify(source, matrix, width, height, turns = 0) {
  const [a, b, c, d, e, f, g, h] = matrix;
  const [output, start, dx, dy] = rotatedRaster(width, height, turns);
  const stepX = a / width;
  const stepY = d / width;
  const stepW = g / width;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    let nx = b * v + c + stepX / 2;
    let ny = e * v + f + stepY / 2;
    let nw = h * v + 1 + stepW / 2;
    let index = start + y * dy;
    for (let x = 0; x < width; x++, index += dx, nx += stepX, ny += stepY, nw += stepW) {
      const inverse = 1 / nw;
      putSample(source, output.data, index, nx * inverse * source.width - 0.5, ny * inverse * source.height - 0.5);
    }
  }
  return output;
}

function grayRegion(source, left, right, maxSide) {
  const [width, height] = fit(right - left, source.height, maxSide);
  const gray = new Uint8Array(width * height);
  const xScale = (right - left) / width;
  const yScale = source.height / height;
  const { data } = source;
  const at = index => luma(data[index * 4], data[index * 4 + 1], data[index * 4 + 2]);
  if (xScale === 1 && yScale === 1) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) gray[y * width + x] = at(y * source.width + left + x);
    }
  } else {
    for (let y = 0; y < height; y++) {
      const row0 = Math.floor((y + 0.25) * yScale) * source.width;
      const row1 = Math.floor((y + 0.75) * yScale) * source.width;
      for (let x = 0; x < width; x++) {
        const x0 = left + Math.floor((x + 0.25) * xScale);
        const x1 = left + Math.floor((x + 0.75) * xScale);
        gray[y * width + x] = (at(row0 + x0) + at(row0 + x1) + at(row1 + x0) + at(row1 + x1) + 2) >> 2;
      }
    }
  }
  return { gray, width, height };
}

// Text ink is darker than nearby paper along y even when the page is shaded.
function inkAt(gray, width, height, x, y, gap) {
  const up = Math.max(0, y - gap) * width + x;
  const down = Math.min(height - 1, y + gap) * width + x;
  return Math.max(0, Math.max(gray[up], gray[down]) - gray[y * width + x] - 12);
}

function estimateGutter({ gray, width, height }) {
  if (width < 36 || height < 28) return 0.5;
  const bands = 6;
  const gap = clamp(Math.round(height * 0.012), 2, 6);
  const light = new Float32Array(bands * (width + 1));
  const ink = new Float32Array(light.length);
  for (let band = 0; band < bands; band++) {
    const y0 = Math.round(height * (0.08 + 0.84 * band / bands));
    const y1 = Math.round(height * (0.08 + 0.84 * (band + 1) / bands));
    const base = band * (width + 1);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let text = 0;
      for (let y = y0; y < y1; y++) {
        sum += gray[y * width + x];
        text += inkAt(gray, width, height, x, y, gap);
      }
      light[base + x + 1] = light[base + x] + sum / (y1 - y0);
      ink[base + x + 1] = ink[base + x] + text / (y1 - y0);
    }
  }
  const narrow = Math.max(1, Math.round(width * 0.008));
  const shoulder = Math.max(3, Math.round(width * 0.044));
  const textNear = Math.max(2, Math.round(width * 0.022));
  const textFar = Math.max(textNear + 2, Math.round(width * 0.11));
  const mean = (array, base, a, b) => (array[base + b] - array[base + a]) / (b - a);
  let bestScore = 0;
  let best = 0.5;
  for (let x = Math.ceil(width * 0.34); x < width * 0.66; x++) {
    let ridgeScore = 0;
    let valleyScore = 0;
    let ridgeBands = 0;
    let valleyBands = 0;
    for (let band = 0; band < bands; band++) {
      const base = band * (width + 1);
      const center = mean(light, base, x - narrow, x + narrow + 1);
      const ridge = Math.min(mean(light, base, x - shoulder - narrow, x - shoulder + narrow + 1),
        mean(light, base, x + shoulder - narrow, x + shoulder + narrow + 1)) - center;
      if (ridge > 5) {
        ridgeBands++;
        ridgeScore += Math.min(48, ridge);
      }
      const textCenter = mean(ink, base, x - narrow, x + narrow + 1);
      const textSide = Math.min(mean(ink, base, x - textFar, x - textNear),
        mean(ink, base, x + textNear, x + textFar));
      if (textSide > 1.8 && textCenter < textSide * 0.56) {
        valleyBands++;
        valleyScore += Math.min(12, textSide - textCenter);
      }
    }
    const score = Math.max(ridgeBands >= 4 ? ridgeScore / bands : 0,
      valleyBands >= 4 ? valleyScore * 1.4 / bands : 0) - 24 * Math.abs((x + 0.5) / width - 0.5);
    if (score > bestScore) {
      bestScore = score;
      best = (x + 0.5) / width;
    }
  }
  return bestScore >= 4 ? best : 0.5;
}

function spreadGutter(source, geometry, spreadTurns) {
  if (!spreadTurns) return sourceGutter(source, geometry);
  const input = readSource(source, geometry, GUTTER_SIDE * 2);
  const [width, height] = fit(geometry.width, geometry.height, GUTTER_SIDE);
  const upright = rectify(input, geometry.matrix, width, height);
  const rotated = rotateImageData(upright, spreadTurns);
  return estimateGutter(grayRegion(rotated, 0, rotated.width, GUTTER_SIDE));
}

function sourceGutter(source, geometry) {
  const input = readSource(source, geometry, GUTTER_SIDE * 2);
  const [width, height] = fit(geometry.width, geometry.height, GUTTER_SIDE);
  return estimateGutter(grayRegion(rectify(input, geometry.matrix, width, height), 0, width, GUTTER_SIDE));
}

export function detectGutter(source, corners) {
  return sourceGutter(source, cropGeometry(source, corners));
}

export function detectSpreadGutter(source, corners, spreadTurns = 0) {
  return spreadGutter(source, cropGeometry(source, corners), quarterTurns(spreadTurns));
}

function textProfiles({ gray, width, height }) {
  const count = clamp(Math.round(width / 19), 8, 16);
  const step = 0.86 * (width - 1) / (count - 1);
  const radius = Math.max(2, Math.floor(step * 0.42));
  const gap = clamp(Math.round(height * 0.012), 2, 7);
  const profiles = [];
  for (let i = 0; i < count; i++) {
    const center = 0.07 * (width - 1) + i * step;
    const start = Math.max(1, Math.round(center - radius));
    const end = Math.min(width - 1, Math.round(center + radius));
    const density = new Float32Array(height);
    for (let y = 1; y < height - 1; y++) {
      let sum = 0;
      for (let x = start; x < end; x++) sum += inkAt(gray, width, height, x, y, gap);
      density[y] = sum / (end - start);
    }
    const values = new Float32Array(height);
    for (let y = 1; y < height - 1; y++) values[y] = (density[y - 1] + 2 * density[y] + density[y + 1]) * 0.25;
    profiles.push({ x: 2 * center / (width - 1) - 1, values });
  }
  return profiles;
}

function profileShift(a, b, start, end, limit) {
  const length = end - start;
  let sumA = 0;
  let sqA = 0;
  for (let y = start; y < end; y++) {
    sumA += a[y];
    sqA += a[y] * a[y];
  }
  const normA = sqA - sumA * sumA / length;
  if (normA < 3 * length) return null;
  const scores = new Float32Array(2 * limit + 1);
  let best = -Infinity;
  let index = 0;
  for (let shift = -limit; shift <= limit; shift++) {
    let sumB = 0;
    let sqB = 0;
    let dot = 0;
    for (let y = start; y < end; y++) {
      const value = b[y + shift];
      sumB += value;
      sqB += value * value;
      dot += a[y] * value;
    }
    const normB = sqB - sumB * sumB / length;
    const score = normB < 3 * length ? -1 : (dot - sumA * sumB / length) / Math.sqrt(normA * normB) - 0.014 * Math.abs(shift);
    scores[shift + limit] = score;
    if (score > best) {
      best = score;
      index = shift + limit;
    }
  }
  if (best < 0.48 || index === 0 || index === scores.length - 1) return null;
  for (let i = 0; i < scores.length; i++) {
    if (Math.abs(i - index) >= 3 && scores[i] > best - 0.048) return null;
  }
  const curvature = scores[index - 1] + scores[index + 1] - 2 * best;
  const fraction = curvature < -0.001 ? clamp((scores[index - 1] - scores[index + 1]) / (2 * curvature), -0.5, 0.5) : 0;
  return { shift: index - limit + fraction, weight: best * best };
}

function fitSlopes(edges) {
  let aa = 0.00015;
  let ab = 0;
  let bb = 0.00035;
  let ra = 0;
  let rb = 0;
  for (const { x0, x1, shift, weight } of edges) {
    const a = x1 - x0;
    const b = x1 * x1 - x0 * x0;
    aa += weight * a * a;
    ab += weight * a * b;
    bb += weight * b * b;
    ra += weight * a * shift;
    rb += weight * b * shift;
  }
  const det = aa * bb - ab * ab;
  return [(ra * bb - rb * ab) / det, (rb * aa - ra * ab) / det];
}

function baselineModel(profiles, height, lower, upper) {
  const limit = clamp(Math.round(height * 0.028), 3, 12);
  const start = Math.max(limit + 1, Math.round(height * lower));
  const end = Math.min(height - limit - 1, Math.round(height * upper));
  if (end - start < 25) return null;
  let edges = [];
  for (let i = 1; i < profiles.length; i++) {
    const a = profiles[i - 1];
    const b = profiles[i];
    const match = profileShift(a.values, b.values, start, end, limit);
    if (match) edges.push({ x0: a.x, x1: b.x, ...match });
  }
  const enough = () => edges.length >= Math.max(4, Math.ceil((profiles.length - 1) * 0.5)) && edges.at(-1).x1 - edges[0].x0 >= 0.92;
  if (!enough()) return null;
  const error = (edge, [a, b]) => Math.abs(edge.shift - (edge.x1 - edge.x0) * (a + b * (edge.x1 + edge.x0)));
  let coefficients = fitSlopes(edges);
  edges = edges.filter(edge => error(edge, coefficients) < Math.max(1.25, height * 0.004));
  if (!enough()) return null;
  coefficients = fitSlopes(edges);
  if (edges.reduce((sum, edge) => sum + error(edge, coefficients), 0) / edges.length > Math.max(0.78, height * 0.0025)) return null;
  const [tilt, bow] = coefficients;
  const min = edges[0].x0;
  const max = edges.at(-1).x1;
  return {
    evidence: Math.abs(bow) * ((max - min) / 2) ** 2,
    offset(x) {
      x = clamp(x, min, max);
      return clamp(x * (tilt + bow * x), -height * 0.072, height * 0.072) / height;
    },
  };
}

function pageCurvature(spread, left, right) {
  const region = grayRegion(spread, left, right, 520);
  if (region.width < 67 || region.height < 74) return null;
  const profiles = textProfiles(region);
  const top = baselineModel(profiles, region.height, 0.10, 0.48);
  const bottom = baselineModel(profiles, region.height, 0.52, 0.90);
  // If independent bands agree on a usable model, allow their curvature to
  // differ. Physical binding can shift the upper and lower lines oppositely.
  if (top && bottom && Math.max(top.evidence, bottom.evidence) >= 0.85) return [top, bottom];
  const whole = baselineModel(profiles, region.height, 0.09, 0.91);
  return whole?.evidence >= 0.85 ? [whole, whole] : null;
}

function bookPage(spread, left, right, maxSide, turns, curve) {
  const [width, height] = fit(right - left, spread.height, maxSide);
  const [output, start, dx, dy] = rotatedRaster(width, height, turns);
  if (!curve && width === right - left && height === spread.height) {
    const inputPixels = new Uint32Array(spread.data.buffer);
    const outputPixels = new Uint32Array(output.data.buffer);
    const step = dx / 4;
    for (let y = 0; y < height; y++) {
      let from = y * spread.width + left;
      let to = (start + y * dy) / 4;
      for (let x = 0; x < width; x++, to += step) outputPixels[to] = inputPixels[from++];
    }
    return output;
  }
  const xScale = (right - left) / width;
  const yScale = spread.height / height;
  const sx = new Float32Array(width);
  const top = curve ? new Float32Array(width) : null;
  const difference = curve ? new Float32Array(width) : null;
  for (let x = 0; x < width; x++) {
    sx[x] = clamp(left + (x + 0.5) * xScale - 0.5, left, right - 1);
    if (!curve) continue;
    const t = 2 * (x + 0.5) / width - 1;
    top[x] = curve[0].offset(t) * spread.height;
    difference[x] = curve[1].offset(t) * spread.height - top[x];
  }
  for (let y = 0; y < height; y++) {
    const sy = (y + 0.5) * yScale - 0.5;
    const v = (y + 0.5) / height;
    const band = clamp((v - 0.29) / 0.42, 0, 1);
    // Anchor outer margins so the correction does not sample off the page.
    const taper = clamp(Math.min(v, 1 - v) / 0.12, 0, 1);
    let index = start + y * dy;
    for (let x = 0; x < width; x++, index += dx) {
      const shift = curve ? (top[x] + difference[x] * band) * taper : 0;
      putSample(spread, output.data, index, sx[x], sy + shift);
    }
  }
  return output;
}

function paperGrid({ width, height, data }) {
  const columns = clamp(Math.round(width / 44), 1, 30);
  const rows = clamp(Math.round(height / 44), 1, 30);
  const histogram = new Uint32Array(256);
  const raw = new Float32Array(columns * rows);
  const grid = new Float32Array(raw.length);
  const dx = width / columns;
  const dy = height / rows;
  const step = Math.max(1, Math.floor(Math.min(dx, dy) / 18));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      histogram.fill(0);
      let count = 0;
      for (let y = Math.floor(row * dy); y < Math.floor((row + 1) * dy); y += step) {
        let p = (y * width + Math.floor(col * dx)) * 4;
        const end = (y * width + Math.floor((col + 1) * dx)) * 4;
        for (; p < end; p += step * 4) {
          histogram[luma(data[p], data[p + 1], data[p + 2])]++;
          count++;
        }
      }
      raw[row * columns + col] = percentile(histogram, count, 0.84);
    }
  }
  // Smooth noise between cells while retaining local changes in illumination.
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      grid[i] = 0.5 * raw[i] + 0.125 * (raw[i - (x > 0 ? 1 : 0)] + raw[i + (x < columns - 1 ? 1 : 0)] +
        raw[i - (y > 0 ? columns : 0)] + raw[i + (y < rows - 1 ? columns : 0)]);
    }
  }
  return { grid, columns, rows };
}

function applyFilter(raster, filter) {
  const { width, height, data } = raster;
  if (filter === 'gray') {
    for (let p = 0; p < data.length; p += 4) data[p] = data[p + 1] = data[p + 2] = luma(data[p], data[p + 1], data[p + 2]);
    return;
  }
  if (filter !== 'auto' && filter !== 'bw') return;
  const { grid, columns, rows } = paperGrid(raster);
  const from = new Uint8Array(width);
  const blend = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const column = clamp((x + 0.5) * columns / width - 0.5, 0, columns - 1);
    from[x] = Math.min(Math.max(0, columns - 2), Math.floor(column));
    blend[x] = column - from[x];
  }
  const row = new Float32Array(columns + 1);
  for (let y = 0; y < height; y++) {
    const r = clamp((y + 0.5) * rows / height - 0.5, 0, rows - 1);
    const lower = Math.floor(r);
    const upper = Math.min(rows - 1, lower + 1);
    const fraction = r - lower;
    for (let i = 0; i < columns; i++) {
      const p = lower * columns + i;
      row[i] = grid[p] + (grid[upper * columns + i] - grid[p]) * fraction;
    }
    row[columns] = row[columns - 1];
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const col = from[x];
      const paper = row[col] + (row[col + 1] - row[col]) * blend[x];
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      if (filter === 'bw') {
        const threshold = Math.max(8, paper - clamp(paper * 0.19, 16, 43));
        data[p] = data[p + 1] = data[p + 2] = luma(r, g, b) < threshold ? 0 : 255;
      } else if (paper < 242) {
        const maximum = Math.max(r, g, b);
        const saturation = (maximum - Math.min(r, g, b)) / Math.max(1, maximum);
        const gain = 1 + (242 / Math.max(155, paper) - 1) * (1 - 0.6 * saturation);
        // Preserve the upper tonal range instead of clipping values above paper white.
        const pivot = 242 / gain;
        const multiplier = maximum <= pivot ? gain : (242 + (maximum - pivot) * 13 / (255 - pivot)) / maximum;
        data[p] = r * multiplier;
        data[p + 1] = g * multiplier;
        data[p + 2] = b * multiplier;
      }
    }
  }
}

function invertMatrix(matrix) {
  const [a, b, c, d, e, f, g, h] = matrix;
  return [
    e - f * h, c * h - b, b * f - c * e,
    f * g - d, a - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d,
  ];
}

function curveShift(curve, u, v) {
  if (!curve) return 0;
  const t = 2 * u - 1;
  const top = curve[0].offset(t);
  const bottom = curve[1].offset(t);
  const band = clamp((v - 0.29) / 0.42, 0, 1);
  const taper = clamp(Math.min(v, 1 - v) / 0.12, 0, 1);
  return (top + (bottom - top) * band) * taper;
}

function unrotatePoint(u, v, turns) {
  if (turns === 1) return [v, 1 - u];
  if (turns === 2) return [1 - u, 1 - v];
  if (turns === 3) return [1 - v, u];
  return [u, v];
}

function rotatePoint(u, v, turns) {
  if (turns === 1) return [1 - v, u];
  if (turns === 2) return [1 - u, 1 - v];
  if (turns === 3) return [v, 1 - u];
  return [u, v];
}

function outputPointToSource(geometry, split, side, curve, turns, spreadTurns, uOut, vOut) {
  let [u, v] = unrotatePoint(uOut, vOut, turns);
  if (curve) v += curveShift(curve, u, v);
  if (split != null) u = side === 0 ? u * split : split + u * (1 - split);
  [u, v] = unrotatePoint(u, v, spreadTurns);
  const [a, b, c, d, e, f, g, h] = geometry.matrix;
  const w = g * u + h * v + 1;
  const rx = (a * u + b * v + c) / w;
  const ry = (d * u + e * v + f) / w;
  return {
    sx: (geometry.roi.x + rx * geometry.roi.width) / geometry.sourceWidth,
    sy: (geometry.roi.y + ry * geometry.roi.height) / geometry.sourceHeight,
  };
}

function sourceToSpread(geometry, inverse, spreadTurns, sx, sy) {
  const rx = (sx * geometry.sourceWidth - geometry.roi.x) / geometry.roi.width;
  const ry = (sy * geometry.sourceHeight - geometry.roi.y) / geometry.roi.height;
  const [ia, ib, ic, id, ie, if_, ig, ih, ii] = inverse;
  const w = ig * rx + ih * ry + ii;
  if (Math.abs(w) < 1e-12) return null;
  const u = (ia * rx + ib * ry + ic) / w;
  const v = (id * rx + ie * ry + if_) / w;
  return rotatePoint(u, v, spreadTurns);
}

function sourcePointToOutput(geometry, inverse, split, side, curve, turns, spreadTurns, sx, sy) {
  const oriented = sourceToSpread(geometry, inverse, spreadTurns, sx, sy);
  if (!oriented) return null;
  let [u, v] = oriented;
  if (split != null) u = side === 0 ? u / split : (u - split) / (1 - split);
  if (curve) {
    let shifted = v;
    for (let i = 0; i < 8; i++) shifted = v - curveShift(curve, u, shifted);
    v = shifted;
  }
  const [x, y] = rotatePoint(u, v, turns);
  return { x, y };
}

function outputToSourceScale(geometry, split, side, curve, turns, spreadTurns, outWidth, outHeight, uOut, vOut) {
  const eps = 0.001;
  const p0 = outputPointToSource(geometry, split, side, curve, turns, spreadTurns, uOut, vOut);
  const px = outputPointToSource(geometry, split, side, curve, turns, spreadTurns, uOut + eps, vOut);
  const py = outputPointToSource(geometry, split, side, curve, turns, spreadTurns, uOut, vOut + eps);
  const sx = Math.hypot((px.sx - p0.sx) * geometry.sourceWidth, (px.sy - p0.sy) * geometry.sourceHeight) / (eps * outWidth);
  const sy = Math.hypot((py.sx - p0.sx) * geometry.sourceWidth, (py.sy - p0.sy) * geometry.sourceHeight) / (eps * outHeight);
  return Math.sqrt(Math.max(1e-12, sx * sy));
}

function resolveSpot(geometry, inverse, split, side, curve, turns, spreadTurns, outWidth, outHeight, spot) {
  if (!Number.isFinite(spot?.sx) || !Number.isFinite(spot?.sy) || !Number.isFinite(spot?.sr)) return spot;
  if (spot.sr <= 0) return null;
  const pos = sourcePointToOutput(geometry, inverse, split, side, curve, turns, spreadTurns, spot.sx, spot.sy);
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return null;
  if (pos.x < -1.5 || pos.x > 2.5 || pos.y < -1.5 || pos.y > 2.5) return null;
  const scale = outputToSourceScale(geometry, split, side, curve, turns, spreadTurns, outWidth, outHeight, pos.x, pos.y);
  const radius = (spot.sr * Math.min(geometry.sourceWidth, geometry.sourceHeight)) / (scale * Math.min(outWidth, outHeight));
  if (!Number.isFinite(radius) || radius <= 0) return null;
  return { x: pos.x, y: pos.y, radius };
}

export function createRenderCache() {
  return { source: null, spread: null, curves: new Map() };
}

function resolveRenderCache(option) {
  if (!option || typeof option !== 'object') return undefined;
  return option.curves instanceof Map ? option : option.cache;
}

function spreadForRender(cache, source, geometry, sourceLimit, width, height, spreadTurns) {
  const key = JSON.stringify([geometry.matrix, geometry.roi, geometry.width, geometry.height, geometry.sourceWidth, geometry.sourceHeight, sourceLimit, width, height, spreadTurns]);
  if (cache) {
    cache.curves ??= new Map();
    if (cache.source !== source) {
      cache.source = source;
      cache.spread = null;
      cache.curves.clear();
    }
    if (cache.spread?.key === key) return { key, image: cache.spread.image };
  }
  const input = readSource(source, geometry, sourceLimit);
  const image = rotateImageData(rectify(input, geometry.matrix, width, height), spreadTurns);
  if (cache) cache.spread = { key, image };
  return { key, image };
}

function curvatureForRender(cache, spreadKey, spread, left, right) {
  if (!cache) return pageCurvature(spread, left, right);
  const key = `${spreadKey}|${left}|${right}`;
  if (cache.curves.has(key)) return cache.curves.get(key);
  const curve = pageCurvature(spread, left, right);
  cache.curves.set(key, curve);
  if (cache.curves.size > 24) {
    for (const oldest of cache.curves.keys()) {
      cache.curves.delete(oldest);
      break;
    }
  }
  return curve;
}

export function erasureToSource(source, settings, side, spot, option) {
  const geometry = cropGeometry(source, settings.corners);
  const turns = settings.turns ?? 0;
  const book = settings.mode === 'book';
  const spreadTurns = book ? quarterTurns(settings.spreadTurns) : 0;
  let split = null;
  let curve = null;
  let preW;
  let preH;
  if (!book) {
    [preW, preH] = fit(geometry.width, geometry.height, MAX_PAGE_SIDE, MAX_PIXELS);
  } else {
    const pageLimit = 650;
    const sourceLimit = Math.min(MAX_SOURCE_SIDE, Math.max(ANALYSIS_SIDE, pageLimit * 2));
    const scale = Math.min(1, pageLimit / geometry.height, Math.min(MAX_SOURCE_SIDE, 2 * pageLimit) / geometry.width,
      Math.sqrt(MAX_PIXELS / (geometry.width * geometry.height)));
    const width = Math.max(2, Math.round(geometry.width * scale));
    const height = Math.max(1, Math.round(geometry.height * scale));
    const orientedWidth = spreadTurns % 2 ? height : width;
    const orientedHeight = spreadTurns % 2 ? width : height;
    const rawSplit = settings.split ?? spreadGutter(source, geometry, spreadTurns);
    const seam = Math.round(rawSplit * orientedWidth);
    if (!Number.isFinite(rawSplit) || rawSplit <= 0 || rawSplit >= 1 || seam < 1 || seam >= orientedWidth ||
      Math.min(rawSplit, 1 - rawSplit) * spreadAxis(geometry, spreadTurns) < 8) {
      throw new Error('책의 양쪽 페이지가 보이도록 가운데 접힌 위치를 조정해 주세요.');
    }
    const left = side === 0 ? 0 : seam;
    const right = side === 0 ? seam : orientedWidth;
    if (settings.straighten) {
      const renderCache = resolveRenderCache(option);
      const spread = spreadForRender(renderCache, source, geometry, sourceLimit, width, height, spreadTurns);
      curve = curvatureForRender(renderCache, spread.key, spread.image, left, right);
    }
    split = seam / orientedWidth;
    [preW, preH] = fit(right - left, orientedHeight, pageLimit);
  }
  const outW = turns % 2 ? preH : preW;
  const outH = turns % 2 ? preW : preH;
  const pos = outputPointToSource(geometry, split, side, curve, turns, spreadTurns, spot.x, spot.y);
  const scale = outputToSourceScale(geometry, split, side, curve, turns, spreadTurns, outW, outH, spot.x, spot.y);
  const sr = (spot.radius * Math.min(outW, outH) * scale) / Math.min(geometry.sourceWidth, geometry.sourceHeight);
  return { side, sx: pos.sx, sy: pos.sy, sr };
}

function spreadPageSplit(source, geometry, settings, spreadTurns) {
  const raw = settings.split ?? spreadGutter(source, geometry, spreadTurns);
  if (!Number.isFinite(raw) || raw <= 0 || raw >= 1) return null;
  if (Math.min(raw, 1 - raw) * spreadAxis(geometry, spreadTurns) < 8) return null;
  return raw;
}

// Erasures keep source coordinates. Spread rotation changes which page those
// coordinates fall on, so the stored page has to be chosen again.
export function rebindSpreadErasures(source, settings) {
  const erasures = settings?.erasures ?? [];
  if (settings?.mode !== 'book' || erasures.length === 0) return erasures;
  const geometry = cropGeometry(source, settings.corners);
  const spreadTurns = quarterTurns(settings.spreadTurns);
  const split = spreadPageSplit(source, geometry, settings, spreadTurns);
  if (split == null) return erasures;
  const inverse = invertMatrix(geometry.matrix);
  return erasures.map((spot) => {
    if (!spot || !Number.isFinite(spot.sx) || !Number.isFinite(spot.sy)) return spot;
    const oriented = sourceToSpread(geometry, inverse, spreadTurns, spot.sx, spot.sy);
    if (!oriented || !Number.isFinite(oriented[0])) return spot;
    const side = oriented[0] < split ? 0 : 1;
    return side === spot.side ? spot : { ...spot, side };
  });
}

function eraseSpot({ width, height, data }, spot) {
  const { x, y, radius } = spot;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) return;
  const cx = x * (width - 1);
  const cy = y * (height - 1);
  const r = Math.max(1, Math.min(width, height) * Math.min(1, radius));
  if (cx + r < 0 || cx - r > width - 1 || cy + r < 0 || cy - r > height - 1) return;
  const samples = [];
  for (const zoom of [1.12, 1.33, 1.57, 1.83]) {
    for (let i = 0; i < 24; i++) {
      const angle = 2 * Math.PI * i / 24 + zoom;
      const sx = Math.round(cx + Math.cos(angle) * r * zoom);
      const sy = Math.round(cy + Math.sin(angle) * r * zoom);
      if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
      const p = (sy * width + sx) * 4;
      samples.push({ p, value: luma(data[p], data[p + 1], data[p + 2]) });
    }
  }
  if (!samples.length) return;
  samples.sort((a, b) => a.value - b.value);
  const start = Math.floor(samples.length * 0.53);
  const end = Math.max(start + 1, Math.ceil(samples.length * 0.77));
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let i = start; i < end; i++) {
    const p = samples[i].p;
    red += data[p];
    green += data[p + 1];
    blue += data[p + 2];
  }
  red /= end - start;
  green /= end - start;
  blue /= end - start;
  const core = (r * 0.73) ** 2;
  const outer = r * r;
  for (let py = Math.max(0, Math.ceil(cy - r)); py <= Math.min(height - 1, Math.floor(cy + r)); py++) {
    const squareY = (py - cy) ** 2;
    for (let px = Math.max(0, Math.ceil(cx - r)); px <= Math.min(width - 1, Math.floor(cx + r)); px++) {
      const square = (px - cx) ** 2 + squareY;
      if (square >= outer) continue;
      const p = (py * width + px) * 4;
      if (square <= core) {
        data[p] = red;
        data[p + 1] = green;
        data[p + 2] = blue;
      } else {
        const t = (r - Math.sqrt(square)) / (0.27 * r);
        const weight = t * t * (3 - 2 * t);
        data[p] += (red - data[p]) * weight;
        data[p + 1] += (green - data[p + 1]) * weight;
        data[p + 2] += (blue - data[p + 2]) * weight;
      }
    }
  }
}

function finishPage(raster, settings, side, resolve) {
  applyFilter(raster, settings.filter);
  for (const spot of settings.erasures ?? []) {
    if (spot?.side !== side) continue;
    const resolved = resolve ? resolve(spot) : spot;
    if (resolved) eraseSpot(raster, resolved);
  }
  const canvas = makeCanvas(raster.width, raster.height);
  canvas.getContext('2d', { alpha: false }).putImageData(raster, 0, 0);
  return canvas;
}

export function renderPages(source, settings, maxSide = 2048, option) {
  const onlySide = typeof option === 'number' ? option : option?.onlySide;
  const renderCache = resolveRenderCache(option);
  const geometry = cropGeometry(source, settings.corners);
  const inverse = invertMatrix(geometry.matrix);
  const turns = settings.turns ?? 0;
  const pageLimit = clamp(Number.isFinite(maxSide) ? maxSide : 2048, 1, MAX_PAGE_SIDE);
  const book = settings.mode === 'book';
  const sourceLimit = Math.min(MAX_SOURCE_SIDE, Math.max(ANALYSIS_SIDE, pageLimit * (book ? 2 : 1.5)));
  if (!book) {
    const input = readSource(source, geometry, sourceLimit);
    const [width, height] = fit(geometry.width, geometry.height, pageLimit, MAX_PIXELS);
    const raster = rectify(input, geometry.matrix, width, height, turns);
    return [finishPage(raster, settings, 0, (spot) => resolveSpot(geometry, inverse, null, 0, null, turns, 0, raster.width, raster.height, spot))];
  }
  const scale = Math.min(1, pageLimit / geometry.height, Math.min(MAX_SOURCE_SIDE, 2 * pageLimit) / geometry.width,
    Math.sqrt(MAX_PIXELS / (geometry.width * geometry.height)));
  const width = Math.max(2, Math.round(geometry.width * scale));
  const height = Math.max(1, Math.round(geometry.height * scale));
  const spreadTurns = quarterTurns(settings.spreadTurns);
  const spread = spreadForRender(renderCache, source, geometry, sourceLimit, width, height, spreadTurns);
  const orientedWidth = spread.image.width;
  const split = settings.split ?? spreadGutter(source, geometry, spreadTurns);
  const seam = Math.round(split * orientedWidth);
  if (!Number.isFinite(split) || split <= 0 || split >= 1 || seam < 1 || seam >= orientedWidth ||
    Math.min(split, 1 - split) * spreadAxis(geometry, spreadTurns) < 8) {
    throw new Error('책의 양쪽 페이지가 보이도록 가운데 접힌 위치를 조정해 주세요.');
  }
  const actualSplit = seam / orientedWidth;
  const pages = new Array(2);
  for (const side of onlySide === 0 || onlySide === 1 ? [onlySide] : [0, 1]) {
    const left = side === 0 ? 0 : seam;
    const right = side === 0 ? seam : orientedWidth;
    const curve = settings.straighten ? curvatureForRender(renderCache, spread.key, spread.image, left, right) : null;
    const raster = bookPage(spread.image, left, right, pageLimit, turns, curve);
    pages[side] = finishPage(raster, settings, side, (spot) => resolveSpot(geometry, inverse, actualSplit, side, curve, turns, spreadTurns, raster.width, raster.height, spot));
  }
  return pages;
}
