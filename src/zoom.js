export const zoomLevels = [1, 1.5, 2, 2.5, 3, 4];
export const minZoom = zoomLevels[0];
export const maxZoom = zoomLevels[zoomLevels.length - 1];

export function clampZoom(value) {
  if (!Number.isFinite(value)) return minZoom;
  return Math.max(minZoom, Math.min(maxZoom, value));
}

export function nextZoom(value, direction) {
  const current = clampZoom(value);
  if (direction > 0) return zoomLevels.find((level) => level > current + 0.001) ?? maxZoom;
  if (direction < 0) return [...zoomLevels].reverse().find((level) => level < current - 0.001) ?? minZoom;
  return current;
}

export function maxPanOffset(contentSize, viewportSize, scale) {
  if (!Number.isFinite(contentSize) || !Number.isFinite(viewportSize) || !Number.isFinite(scale)) return 0;
  return Math.max(0, (contentSize * scale - viewportSize) / 2);
}

export function clampedPan(pan, { contentWidth, contentHeight, viewportWidth, viewportHeight, scale }) {
  const maxX = maxPanOffset(contentWidth, viewportWidth, scale);
  const maxY = maxPanOffset(contentHeight, viewportHeight, scale);
  const x = Number.isFinite(pan?.x) ? pan.x : 0;
  const y = Number.isFinite(pan?.y) ? pan.y : 0;
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

export function formatZoom(scale) {
  return `${Math.round(clampZoom(scale) * 100)}%`;
}

export function normalizeWheelDelta(deltaY, deltaMode = 0, pageHeight = 400) {
  if (!Number.isFinite(deltaY)) return 0;
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * (Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 400);
  return deltaY;
}
