const maxRecordingMs = 15000;
const sampleRate = 16000;

export function canRecordBrowserSpeech() {
  return Boolean(globalThis.navigator?.mediaDevices?.getUserMedia &&
    globalThis.MediaRecorder && globalThis.OfflineAudioContext && globalThis.Worker && globalThis.WebAssembly);
}

export function recordBrowserSpeech(signal, onStart) {
  let recorder;
  let stop = () => {};
  const audio = new Promise((resolve, reject) => {
    let stream;
    let timer;
    let finished = false;
    const chunks = [];

    function finish(error, blob) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (recorder) {
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.ondataavailable = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      stream?.getTracks().forEach((track) => track.stop());
      if (error) reject(error);
      else resolve(blob);
    }

    function abort() {
      finish(signal.reason);
    }

    stop = () => {
      if (!recorder) finish(new DOMException("Recording cancelled.", "AbortError"));
      else if (recorder.state === "recording") recorder.stop();
    };

    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }).then((input) => {
      stream = input;
      if (finished) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data);
      };
      recorder.onerror = () => finish(new Error("The microphone stopped recording. Try again."));
      recorder.onstop = () => finish(null, new Blob(chunks, { type: recorder.mimeType }));
      recorder.start();
      timer = setTimeout(stop, maxRecordingMs);
      onStart();
    }).catch(finish);
  });
  return { stop: () => stop(), audio };
}

export async function prepareSpeechAudio(blob) {
  if (!blob.size) return null;
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  let samples = decoded.getChannelData(0);
  if (decoded.numberOfChannels > 1) {
    const mono = new OfflineAudioContext(1, decoded.length, sampleRate);
    const source = mono.createBufferSource();
    source.buffer = decoded;
    source.connect(mono.destination);
    source.start();
    samples = (await mono.startRendering()).getChannelData(0);
  }
  return samples.some((sample) => Math.abs(sample) >= 0.002) ? samples.slice() : null;
}

export function transcribeBrowserSpeech(samples, language, signal, onTranscribing) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./browserSpeech.worker.js", import.meta.url), { type: "module" });
    const timer = setTimeout(() => finish(new Error("Speech recognition timed out. Try again or use keyboard dictation.")), 120000);

    function finish(error, text) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(text);
    }

    function abort() {
      finish(signal.reason);
    }

    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.status === "transcribing") onTranscribing();
      else if (data.status === "success") finish(null, data.text);
      else finish(new Error("Couldn’t recognize speech on this device. Try again or use keyboard dictation."));
    };
    worker.onerror = () => finish(new Error("Couldn’t load browser speech recognition. Try again or use keyboard dictation."));
    worker.postMessage({ samples, language }, [samples.buffer]);
  });
}
