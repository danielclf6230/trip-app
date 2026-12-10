import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
// Use the WebAssembly asset from this build.
env.backends.onnx.wasm.wasmPaths = undefined;

const rate = 16000;
const speechThreshold = 0.006;
const minSpeech = rate * 0.25;
const firstPreview = rate * 0.7;
const updateInterval = rate;
const pauseLength = rate * 0.65;
const japanesePauseLength = rate * 0.24;
const japaneseFrameSize = rate * 0.02;
const maxSegment = rate * 16;

let model;
let session;
let decoding = false;

function loadModel(language) {
  model ??= (language === "ja"
    ? import("./japaneseSpeechModel").then(({ loadJapaneseSpeechModel }) => loadJapaneseSpeechModel())
    : pipeline("automatic-speech-recognition", "Xenova/whisper-base", {
      revision: "64da57285918e20ea79ea5c88eed7197933abaa8",
      device: "wasm",
      dtype: "q8",
    })).catch((error) => {
    model = null;
    throw error;
  });
  return model;
}

function downsample(samples, sampleRate) {
  if (sampleRate === rate) return samples;
  const ratio = sampleRate / rate;
  const audio = new Float32Array(Math.round(samples.length / ratio));
  if (sampleRate < rate) {
    for (let i = 0; i < audio.length; i++) {
      const position = i * ratio;
      const left = Math.floor(position);
      const right = Math.min(left + 1, samples.length - 1);
      audio[i] = samples[left] + (samples[right] - samples[left]) * (position - left);
    }
    return audio;
  }
  for (let i = 0, left = 0; i < audio.length; i++) {
    const right = Math.min(samples.length, Math.max(left + 1, Math.round((i + 1) * ratio)));
    let sum = 0;
    for (let j = left; j < right; j++) sum += samples[j];
    audio[i] = sum / (right - left);
    left = right;
  }
  return audio;
}

function hasSpeech(samples) {
  const energy = samples.reduce((sum, sample) => sum + sample * sample, 0);
  return energy > speechThreshold ** 2 * samples.length;
}

function finishSegment(current) {
  const { active } = current;
  current.active = null;
  if (active && active.voiced >= minSpeech) current.finals.push(active);
}

function addFrame(current, samples, preRollFrames) {
  if (!samples.length) return;
  const voiced = hasSpeech(samples);
  if (!current.active) {
    if (!voiced) {
      current.preRoll.push(samples);
      if (current.preRoll.length > preRollFrames) current.preRoll.shift();
      return;
    }
    current.active = {
      chunks: current.preRoll,
      length: current.preRoll.reduce((total, chunk) => total + chunk.length, 0),
      voiced: 0,
      trailing: 0,
      decoded: 0,
      lastText: "",
    };
    current.preRoll = [];
  }
  const segment = current.active;
  segment.chunks.push(samples);
  segment.length += samples.length;
  if (voiced) segment.voiced += samples.length;
  segment.trailing = voiced ? 0 : segment.trailing + samples.length;
  const silence = current.language === "ja" ? japanesePauseLength : pauseLength;
  if (segment.trailing >= silence || segment.length >= maxSegment) finishSegment(current);
}

function addAudio(current, samples) {
  if (current.language === "ja") {
    for (let offset = 0; offset < samples.length; offset += japaneseFrameSize) {
      addFrame(current, samples.subarray(offset, offset + japaneseFrameSize), 10);
    }
  } else {
    addFrame(current, samples, 2);
  }
}

async function runDecoder() {
  const current = session;
  if (decoding || !current?.recognize) return;

  const final = current.finals.shift();
  const active = current.active;
  const previewReady = active && active.voiced - active.decoded >= (active.decoded ? updateInterval : firstPreview);
  const segment = final ?? (previewReady ? active : null);
  if (!segment) {
    if (current.stopping) {
      session = null;
      globalThis.postMessage({ id: current.id, type: "done" });
    }
    return;
  }

  const length = segment.length;
  const voiced = segment.voiced;
  decoding = true;
  try {
    let text = segment.lastText;
    let update = false;
    // Reuse the last preview when only trailing silence has arrived.
    if (segment.decoded !== voiced) {
      const samples = new Float32Array(length - segment.trailing);
      let offset = 0;
      for (const chunk of segment.chunks) {
        const remaining = samples.length - offset;
        if (!remaining) break;
        const input = chunk.subarray(0, remaining);
        samples.set(input, offset);
        offset += input.length;
      }
      const output = await current.recognize(samples, {
        language: current.language,
        task: "transcribe",
        max_new_tokens: 128,
      });
      const recognized = output.text.trim();
      update = Boolean(recognized);
      text = recognized || segment.lastText;
    }
    if (session !== current) return;
    if (text && (final || update)) {
      globalThis.postMessage({ id: current.id, type: "text", text, final: Boolean(final) });
    }
    segment.lastText = text;
    segment.decoded = voiced;
  } catch {
    if (session === current) {
      session = null;
      globalThis.postMessage({ id: current.id, type: "error" });
    }
  } finally {
    decoding = false;
    void runDecoder();
  }
}

globalThis.onmessage = async ({ data }) => {
  const { id, type } = data;
  if (type === "start") {
    const current = { id, language: data.language, active: null, finals: [], preRoll: [], stopping: false };
    session = current;
    try {
      const recognize = await loadModel(data.language);
      if (session !== current) return;
      current.recognize = recognize;
      globalThis.postMessage({ id, type: "ready" });
    } catch {
      if (session !== current) return;
      session = null;
      globalThis.postMessage({ id, type: "error" });
    }
  } else if (session?.id === id) {
    if (type === "audio") {
      addAudio(session, downsample(data.samples, data.sampleRate));
      void runDecoder();
    } else if (type === "stop") {
      finishSegment(session);
      session.stopping = true;
      void runDecoder();
    } else if (type === "cancel") {
      session = null;
    }
  }
};
