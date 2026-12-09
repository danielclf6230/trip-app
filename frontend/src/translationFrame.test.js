import test from "node:test";
import assert from "node:assert/strict";
import { cameraMoved, lineRegion } from "./translationFrame.js";

test("OCR regions match percentages of the analyzed image even at the edges", () => {
  assert.deepEqual(lineRegion({ x0: 900, y0: 360, x1: 990, y1: 414 }, 1000, 900), {
    left: 90, top: 40, width: 9, height: 6,
  });
  assert.deepEqual(lineRegion({ x0: -10, y0: 450, x1: 150, y1: 520 }, 500, 500), {
    left: 0, top: 90, width: 30, height: 10,
  });
});

test("drops stale overlays when the camera moves but tolerates minor lighting noise", () => {
  const before = { aspect: 75, levels: Array(100).fill(100) };
  assert.equal(cameraMoved(before, { aspect: 76, levels: Array(100).fill(102) }), false);
  assert.equal(cameraMoved(before, { aspect: 133, levels: before.levels }), true);
  assert.equal(cameraMoved(before, { aspect: 75, levels: [...Array(12).fill(125), ...Array(88).fill(100)] }), true);
});
