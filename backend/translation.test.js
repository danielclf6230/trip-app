import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { translationRouter } from "./translation.js";

test("translation validates inputs and relays only requested text with the server key", async (t) => {
  const previous = process.env.AZURE_TRANSLATOR_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.AZURE_TRANSLATOR_KEY;
    else process.env.AZURE_TRANSLATOR_KEY = previous;
  });
  delete process.env.AZURE_TRANSLATOR_KEY;
  let relayed;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 7 }; next(); });
  app.use("/translate", translationRouter({
    fetchTranslation: async (url, options) => {
      relayed = { url, options };
      return Response.json([{ translations: [{ text: "叉燒飯" }] }]);
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const endpoint = "http://127.0.0.1:" + server.address().port + "/translate";
  const request = (body) => fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.deepEqual(await (await fetch(endpoint)).json(), { configured: false });
  const body = { from: "ja", to: "yue", lines: ["チャーシューご飯"] };
  assert.equal((await request(body)).status, 503);
  process.env.AZURE_TRANSLATOR_KEY = "test-only";
  assert.equal((await request({ ...body, to: "invalid" })).status, 400);
  assert.deepEqual(await (await request(body)).json(), { lines: ["叉燒飯"] });
  assert.equal(relayed.url.searchParams.get("to"), "yue");
  assert.deepEqual(JSON.parse(relayed.options.body), [{ Text: body.lines[0] }]);
  assert.equal(relayed.options.headers["Ocp-Apim-Subscription-Key"], "test-only");
});
