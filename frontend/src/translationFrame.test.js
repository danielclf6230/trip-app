import test from "node:test";
import assert from "node:assert/strict";
import { latinOnlyLine, lineRegion } from "./translationFrame.js";

test("OCR regions match percentages of the analyzed image even at the edges", () => {
  assert.deepEqual(lineRegion({ x0: 900, y0: 360, x1: 990, y1: 414 }, 1000, 900), {
    left: 90, top: 40, width: 9, height: 6,
  });
  assert.deepEqual(lineRegion({ x0: -10, y0: 450, x1: 150, y1: 520 }, 500, 500), {
    left: 0, top: 90, width: 30, height: 10,
  });
});

test("detects misread Latin-only CJK lines without flagging prices or mixed text", () => {
  assert.equal(latinOnlyLine("BOEH TREY ¥800", "ja"), true);
  assert.equal(latinOnlyLine("Coffee ¥800", "zh-Hant"), true);
  assert.equal(latinOnlyLine("咖啡 Latte ¥800", "zh-Hant"), false);
  assert.equal(latinOnlyLine("¥800", "zh-Hant"), false);
  assert.equal(latinOnlyLine("Beef soup", "en"), false);
});
