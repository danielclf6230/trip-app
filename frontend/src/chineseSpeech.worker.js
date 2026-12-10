import { createOnlineRecognizer, OnlineRecognizerTypes } from "@sherpaw/asr";
import { Converter } from "opencc-js/cn2t";
import { loadSherpaModel } from "./sherpaSpeechModel";

const mandarin = {
  base: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01/resolve/763e4e5169ede1a08c65ee03b20ee6adb797ad0a/",
  cacheName: "trip-tools-mandarin-model",
  files: ["model.int8.onnx", "tokens.txt"],
  type: OnlineRecognizerTypes.Zipformer2CTC,
  config: { zipformer2Ctc: { model: "/model.int8.onnx" } },
};
const cantonese = {
  base: "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en/resolve/86931b152d37c908528b44d30b431c24a19770da/",
  cacheName: "trip-tools-cantonese-model",
  files: ["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"],
  type: OnlineRecognizerTypes.Paraformer,
  config: { paraformer: { encoder: "/encoder.int8.onnx", decoder: "/decoder.int8.onnx" } },
};
const toTraditional = {
  "zh-Hant": Converter({ from: "cn", to: "tw" }),
  yue: Converter({ from: "cn", to: "hk" }),
};
let loading;
let session;

function loadRecognizer(language) {
  const model = language === "yue" ? cantonese : mandarin;
  return loadSherpaModel(model, (module) => createOnlineRecognizer(module, {
    type: model.type,
    modelConfig: { ...model.config, tokens: "/tokens.txt", debug: 0 },
    rule2MinTrailingSilence: 0.8,
  }));
}

function releaseStream() {
  session?.stream?.free();
  session = null;
}

function decode(current, final = false) {
  const { id, recognizer, stream, convert } = current;
  const hasNewAudio = recognizer.isReady(stream);
  if (!hasNewAudio && !final) return;
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  const text = recognizer.getResult(stream).text.trim();
  const endpoint = final || recognizer.isEndpoint(stream);
  if (text) {
    globalThis.postMessage({ id, type: "text", text: convert ? convert(text) : text, final: endpoint });
  }
  if (endpoint) recognizer.reset(stream);
}

globalThis.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    if (type === "start") {
      releaseStream();
      const current = { id, convert: toTraditional[data.language] };
      session = current;
      loading ??= loadRecognizer(data.language).catch((error) => {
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
