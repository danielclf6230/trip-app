import { createOnlineRecognizer, initASRModule, OnlineRecognizerTypes } from "@sherpaw/asr";
import { Converter } from "opencc-js/cn2t";

const modelBase = "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01/resolve/763e4e5169ede1a08c65ee03b20ee6adb797ad0a/";
const traditional = Converter({ from: "cn", to: "tw" });
let loading;
let session;

async function modelFile(name) {
  const cache = await globalThis.caches?.open("trip-tools-mandarin-model").catch(() => {});
  const url = modelBase + name;
  const saved = await cache?.match(url).catch(() => {});
  if (saved) return new Uint8Array(await saved.arrayBuffer());
  const response = await fetch(url);
  if (!response.ok) throw new Error("Couldn’t download the Mandarin speech model.");
  if (cache) void cache.put(url, response.clone()).catch(() => {});
  return new Uint8Array(await response.arrayBuffer());
}

async function loadRecognizer() {
  const [module, model, tokens] = await Promise.all([
    initASRModule(),
    modelFile("model.int8.onnx"),
    modelFile("tokens.txt"),
  ]);
  module.FS_createDataFile("/", "model.onnx", model, true, false, true);
  module.FS_createDataFile("/", "tokens.txt", tokens, true, false, true);
  const recognizer = createOnlineRecognizer(module, {
    type: OnlineRecognizerTypes.Zipformer2CTC,
    modelConfig: { zipformer2Ctc: { model: "/model.onnx" }, tokens: "/tokens.txt", debug: 0 },
    rule2MinTrailingSilence: 0.8,
  });
  if (!recognizer.handle) throw new Error("Couldn’t start Mandarin speech recognition.");
  return recognizer;
}

function releaseStream() {
  session?.stream?.free();
  session = null;
}

function decode(current, final = false) {
  const { id, recognizer, stream, traditionalScript } = current;
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const text = recognizer.getResult(stream).text.trim();
  const endpoint = final || recognizer.isEndpoint(stream);
  if (text && (endpoint || text !== current.lastText)) {
    globalThis.postMessage({ id, type: "text", text: traditionalScript ? traditional(text) : text, final: endpoint });
  }
  if (endpoint) recognizer.reset(stream);
  current.lastText = endpoint ? "" : text;
}

globalThis.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    if (type === "start") {
      releaseStream();
      const current = { id, traditionalScript: data.language === "zh-Hant", lastText: "" };
      session = current;
      loading ??= loadRecognizer().catch((error) => {
        loading = null;
        throw error;
      });
      const recognizer = await loading;
      if (session !== current) return;
      current.recognizer = recognizer;
      current.stream = recognizer.createStream();
      globalThis.postMessage({ id, type: "ready" });
    } else if (session?.id === id) {
      if (type === "cancel") releaseStream();
      if (type === "audio") {
        session.stream.acceptWaveform(data.sampleRate, data.samples);
        decode(session);
      }
      if (type === "stop") {
        session.stream.acceptWaveform(data.sampleRate, new Float32Array(Math.round(data.sampleRate * 0.65)));
        session.stream.inputFinished();
        decode(session, true);
        releaseStream();
        globalThis.postMessage({ id, type: "done" });
      }
    }
  } catch {
    if (session?.id !== id) return;
    releaseStream();
    globalThis.postMessage({ id, type: "error" });
  }
};
