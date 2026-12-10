import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { translationRouter } from "./translation.js";
import { withoutPrice } from "../frontend/src/translationFrame.js";

function visionWord(text, x, y, boundary) {
  return {
    symbols: [...text].map((character, index, characters) => {
      const left = x + index * 10;
      return {
        text: character,
        boundingBox: { vertices: [{ x: left, y }, { x: left + 10, y }, { x: left + 10, y: y + 10 }, { x: left, y: y + 10 }] },
        ...(index === characters.length - 1 && { property: { detectedBreak: { type: boundary } } }),
      };
    }),
  };
}

test("Google photo translation preserves OCR positions and sends only the dish name for translation", async (t) => {
  const previous = process.env.GOOGLE_CLOUD_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.GOOGLE_CLOUD_API_KEY;
    else process.env.GOOGLE_CLOUD_API_KEY = previous;
  });
  delete process.env.GOOGLE_CLOUD_API_KEY;
  const calls = [];
  let activeTrip = 13;
  let ownsAGroup = true;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 7 }; next(); });
  app.use("/translate", translationRouter({
    canTranslate: async (userId, tripId) => {
      assert.equal(userId, 7);
      return ownsAGroup && [12, 13].includes(tripId ?? activeTrip);
    },
    fetchGoogle: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body), headers: options.headers });
      if (url.startsWith("https://vision.googleapis.com/")) {
        const words = [
          visionWord("焼き鳥", 10, 20, "SPACE"),
          visionWord("¥800", 100, 20, "LINE_BREAK"),
          visionWord("ラーメン", 10, 45, "LINE_BREAK"),
          visionWord("¥900", 100, 45, "LINE_BREAK"),
        ];
        return Response.json({ responses: [{ fullTextAnnotation: { pages: [{ blocks: [{ paragraphs: [{ words }] }] }] } }] });
      }
      return Response.json({ data: { translations: [{ translatedText: "烤雞串" }] } });
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const endpoint = "http://127.0.0.1:" + server.address().port + "/translate";
  const ownerStatus = endpoint + "?tripId=12";
  const request = (path, body, tripId = 12) => fetch(endpoint + path + "?tripId=" + tripId, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const photo = { language: "ja", image: "/9j/AA==" };
  const translation = { from: "ja", to: "zh-Hant", lines: ["焼き鳥"] };
  assert.deepEqual(await (await fetch(ownerStatus)).json(), { configured: false, cloudOcr: false });
  assert.equal((await request("/photo", photo)).status, 503);
  assert.equal((await request("", translation)).status, 503);
  process.env.GOOGLE_CLOUD_API_KEY = "test-only";
  assert.deepEqual(await (await fetch(ownerStatus)).json(), { configured: true, cloudOcr: true });
  assert.equal((await fetch(endpoint)).status, 200);
  activeTrip = 12;
  assert.equal((await fetch(endpoint)).status, 200);
  assert.equal((await fetch(endpoint + "?tripId=13")).status, 200);
  assert.equal((await fetch(endpoint + "?tripId=99")).status, 403);
  ownsAGroup = false;
  assert.equal((await fetch(endpoint + "?tripId=13")).status, 403);
  assert.equal((await request("/photo", photo, 13)).status, 403);
  assert.equal((await request("", translation, 13)).status, 403);
  ownsAGroup = true;
  assert.equal((await request("/photo", photo, 99)).status, 403);
  assert.equal((await request("/photo", photo, "invalid")).status, 400);
  assert.equal((await request("/photo", { ...photo, image: "invalid" })).status, 400);
  assert.equal((await request("", { ...translation, to: "invalid" })).status, 400);
  assert.equal(calls.length, 0);

  const { lines } = await (await request("/photo", photo, 13)).json();
  assert.deepEqual(lines.map(({ text }) => text), ["焼き鳥 ¥800", "ラーメン"]);
  const dish = withoutPrice(lines[0], "ja");
  assert.equal(dish.text, "焼き鳥");
  assert.deepEqual(dish.box, { x0: 10, y0: 20, x1: 40, y1: 30 });
  assert.deepEqual(await (await request("", { ...translation, lines: [dish.text] }, 13)).json(), { lines: ["烤雞串"] });
  assert.deepEqual(calls.map(({ url, body }) => ({ url, body })), [
    {
      url: "https://vision.googleapis.com/v1/images:annotate",
      body: { requests: [{ image: { content: photo.image }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }], imageContext: { languageHints: ["ja"] } }] },
    },
    {
      url: "https://translation.googleapis.com/language/translate/v2",
      body: { q: ["焼き鳥"], target: "zh-TW", source: "ja", format: "text" },
    },
  ]);
  assert.ok(calls.every(({ headers }) => headers["X-Goog-Api-Key"] === "test-only"));

  assert.equal((await request("", { from: "yue", to: "ja", lines: ["唔該，埋單。"] })).status, 200);
  assert.equal((await request("", { from: "ja", to: "yue", lines: ["お会計をお願いします。"] })).status, 200);
  assert.deepEqual(calls.slice(-2).map(({ body }) => [body.source, body.target]), [["yue", "ja"], ["ja", "yue"]]);
});
