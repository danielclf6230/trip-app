import assert from "node:assert/strict";
import test from "node:test";
import { createStableSpeech } from "./stableSpeech.js";

test("live speech publishes agreed whole words and applies final corrections on a pause", () => {
  const update = createStableSpeech("en-US", 300);
  assert.equal(update("Take the training", false), "");
  assert.equal(update("Take the train", false), "Take the");
  assert.equal(update("Take the train to Tok", false), "Take the train");
  assert.equal(update("Take the tram to Tokyo.", true), "Take the tram to Tokyo.");
  assert.equal(update("Platform", false), "Take the tram to Tokyo.");
  assert.equal(update("Platform three.", true), "Take the tram to Tokyo. Platform three.");
});

test("live speech recognizes word boundaries in Japanese without spaces", () => {
  const update = createStableSpeech("ja-JP", 300);
  assert.equal(update("東京駅で乗り", false), "");
  assert.equal(update("東京駅で降ります", false), "東京駅で");
  assert.equal(update("東京駅で降ります。", true), "東京駅で降ります。");
});
