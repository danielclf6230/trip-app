import test from "node:test";
import assert from "node:assert/strict";
import { cleanChineseTranslation, latinOnlyLine, lineRegion, normalizeOcrText, withoutPrice } from "./translationFrame.js";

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

test("joins Japanese OCR characters before asking for translation", () => {
  assert.equal(normalizeOcrText("特製 ビ ー フ タ ン シ チ ュ ー", "ja"), "特製ビーフタンシチュー");
  assert.equal(normalizeOcrText("白い カ フ ェ Latte", "ja"), "白いカフェ Latte");
  assert.equal(cleanChineseTranslation("Koumi 的焗通心粉 Roku"), "〔原文〕 的焗通心粉 〔原文〕");
});

test("keeps source prices outside the translated overlay and request", () => {
  const box = { x0: 20, y0: 30, x1: 260, y1: 52 };
  const dish = { text: "コーヒー", bbox: { x0: 20 } };
  const price = { text: "¥800", bbox: { x0: 200 } };
  const line = { text: "コーヒー ¥800", box, words: [dish, price] };
  const split = withoutPrice(line, "ja");
  assert.equal(split.text, "コーヒー");
  assert.equal(split.box.x1, 200);
  assert.equal(withoutPrice({ ...line, text: "コーヒー 800", words: [dish, { ...price, text: "800" }] }, "ja").box.x1, 200);
  assert.equal(withoutPrice({ ...line, text: "800円" }, "ja").text, "");
  assert.equal(withoutPrice({ ...line, text: "ランチメニュー" }, "ja").box.x1, 260);
});
