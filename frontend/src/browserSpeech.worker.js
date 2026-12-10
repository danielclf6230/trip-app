import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
// Use the WebAssembly asset from this build.
env.backends.onnx.wasm.wasmPaths = undefined;

globalThis.onmessage = async ({ data: { samples, language } }) => {
  try {
    const recognize = await pipeline("automatic-speech-recognition", "Xenova/whisper-tiny", {
      revision: "5332fcc35e32a33b86612b9a57a89be7906102b1",
      device: "wasm",
      dtype: "q8",
    });
    globalThis.postMessage({ status: "transcribing" });
    const { text } = await recognize(samples, { language, task: "transcribe", max_new_tokens: 128 });
    globalThis.postMessage({ status: "success", text });
  } catch {
    globalThis.postMessage({ status: "failure" });
  }
};
