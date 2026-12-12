import test from 'node:test';
import assert from 'node:assert/strict';
import { clampedPan, createPinchController, maxZoom, minZoom, pinchTransform } from '../src/zoom.js';

test('pinchTransform scales by distance ratio, clamps to zoom bounds, and shifts by midpoint delta', () => {
  const start = { scale: 1, x: 0, y: 0, distance: 100, midX: 200, midY: 300 };
  const zoomedIn = pinchTransform(start, { x: 120, y: 310 }, { x: 320, y: 310 });
  assert.equal(zoomedIn.scale, 2);
  assert.equal(zoomedIn.x, 20);
  assert.equal(zoomedIn.y, 10);

  const clampedMax = pinchTransform({ scale: 3, x: 0, y: 0, distance: 50, midX: 100, midY: 100 }, { x: 0, y: 100 }, { x: 200, y: 100 });
  assert.equal(clampedMax.scale, maxZoom);

  const clampedMin = pinchTransform({ scale: 1.5, x: 10, y: -10, distance: 200, midX: 100, midY: 100 }, { x: 75, y: 100 }, { x: 125, y: 100 });
  assert.equal(clampedMin.scale, minZoom);

  const zeroDistance = pinchTransform({ scale: 2, x: 15, y: -20, distance: 0, midX: 100, midY: 100 }, { x: 100, y: 100 }, { x: 150, y: 100 });
  assert.deepEqual(zeroDistance, { scale: 2, x: 15, y: -20 });
});

test('createPinchController tracks two-finger pinch and clamps pan when applied', () => {
  const state = { scale: 1, x: 0, y: 0 };
  let applies = 0;
  const pinch = createPinchController({
    getState: () => state,
    apply: ({ scale, x, y }) => {
      applies += 1;
      state.scale = scale;
      const pan = clampedPan({ x, y }, {
        contentWidth: 400,
        contentHeight: 600,
        viewportWidth: 400,
        viewportHeight: 600,
        scale,
      });
      state.x = pan.x;
      state.y = pan.y;
    },
  });

  assert.equal(pinch.down({ pointerId: 1, clientX: 100, clientY: 200 }), false);
  assert.equal(pinch.active(), false);
  assert.equal(pinch.move({ pointerId: 1, clientX: 120, clientY: 200 }), false);
  assert.equal(applies, 0);

  assert.equal(pinch.down({ pointerId: 2, clientX: 200, clientY: 200 }), true);
  assert.equal(pinch.active(), true);

  assert.equal(pinch.move({ pointerId: 2, clientX: 300, clientY: 200 }), true);
  assert.equal(applies, 1);
  assert.equal(state.scale, 2.25);
  assert.equal(state.x, 50);
  assert.equal(state.y, 0);

  pinch.up({ pointerId: 2 });
  assert.equal(pinch.active(), false);
  assert.equal(pinch.move({ pointerId: 1, clientX: 150, clientY: 220 }), false);
  assert.equal(applies, 1);
});
