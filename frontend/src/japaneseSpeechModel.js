import { OfflineRecognizer } from "@sherpaw/asr";
import { loadSherpaModel } from "./sherpaSpeechModel";

const encoder = "encoder-epoch-99-avg-1.int8.onnx";
const decoder = "decoder-epoch-99-avg-1.onnx";
const joiner = "joiner-epoch-99-avg-1.int8.onnx";
const model = {
  base: "https://huggingface.co/reazon-research/reazonspeech-k2-v2/resolve/291488c8151be24d7da4bf7af26e533fad96e407/",
  cacheName: "trip-tools-japanese-model",
  files: [encoder, decoder, joiner, "tokens.txt"],
};

export async function loadJapaneseSpeechModel() {
  const recognizer = await loadSherpaModel(model, (module) => new OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: "/" + encoder, decoder: "/" + decoder, joiner: "/" + joiner },
      tokens: "/tokens.txt",
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    decodingMethod: "greedy_search",
  }, module));
  return (samples) => {
    const stream = recognizer.createStream();
    try {
      stream.acceptWaveform(16000, samples);
      recognizer.decode(stream);
      return recognizer.getResult(stream);
    } finally {
      stream.free();
    }
  };
}
