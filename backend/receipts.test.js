import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { S3Client } from "@aws-sdk/client-s3";
import { receiptRouter } from "./receipts.js";
import { tripForClient } from "./trip-schedule.js";

test("a trip member can upload one private receipt and the uploader is the default payer", async (t) => {
  const env = {
    AWS_REGION: "us-east-2", S3_BUCKET: "test-receipts-bucket",
    AWS_ACCESS_KEY_ID: "TESTKEY", AWS_SECRET_ACCESS_KEY: "test-secret",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const operations = [];
  t.mock.method(S3Client.prototype, "send", async (command) => { operations.push(command.input); return {}; });
  const data = { days: [], notes: "Shared notes", receipts: [] };
  const connection = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
    execute: async (query, args) => {
      if (query.includes("FOR UPDATE")) return [[{ trip_data: data, role: "member" }]];
      if (query.startsWith("SELECT u.name")) {
        assert.equal(args[0], 5);
        if (args[1] === 1) return [[{ name: "Lee" }]];
        return [[]];
      }
      if (query.includes("JSON_SET")) data.receipts = JSON.parse(args[0]);
      return [{}];
    },
  };
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 1 }; next(); });
  app.use("/receipts", receiptRouter({ getConnection: async () => connection },
    async (_userId, tripId) => tripId === 5 ? { trip_data: data, role: "member" } : null));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/receipts";
  const id = "f3a6f05b-4d85-4466-9e8e-a7be9f0f2e98";
  const submit = (tripId, details) => {
    const body = new FormData();
    body.append("details", JSON.stringify(details));
    body.append("receipt", new Blob(["receipt"], { type: "image/png" }), "receipt.png");
    return fetch(base + "?tripId=" + tripId, { method: "POST", body });
  };
  const entry = { id, title: "Dinner", amount: 80, currency: "CAD" };
  assert.equal((await submit(9, entry)).status, 403);
  assert.equal((await submit(5, { ...entry, payerId: 9 })).status, 400);
  assert.equal(operations.length, 0);
  const created = await submit(5, entry);
  assert.equal(created.status, 201);
  const { receipt } = await created.json();
  assert.equal(receipt.payerId, 1);
  assert.equal(receipt.uploadedBy, 1);
  assert.equal(receipt.payerName, "Lee");
  assert.equal(receipt.key, undefined);
  assert.equal(new URL(receipt.url).searchParams.get("X-Amz-Expires"), "3600");
  assert.equal(operations[0].Key, "trip-tools/5/receipts/" + id + ".png");
  assert.equal((await submit(5, entry)).status, 200);
  assert.equal(operations.length, 1);
  assert.equal(data.receipts.length, 1);
  assert.equal(tripForClient(data, true).receipts, undefined);
  assert.equal(tripForClient(data, false).notes, "Shared notes");
});
