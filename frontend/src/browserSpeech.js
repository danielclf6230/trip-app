import captureModule from "./speechCapture.worklet.js?url&no-inline";

export function canStreamBrowserSpeech() {
  return Boolean(globalThis.navigator?.mediaDevices?.getUserMedia && globalThis.AudioContext &&
    globalThis.AudioWorkletNode && globalThis.Worker && globalThis.WebAssembly);
}

export function createBrowserSpeechWorker(kind) {
  return kind === "mandarin" || kind === "cantonese"
    ? new Worker(new URL("./chineseSpeech.worker.js", import.meta.url), { type: "module" })
    : new Worker(new URL("./browserSpeech.worker.js", import.meta.url), { type: "module" });
}

export function streamBrowserSpeech(worker, language, { onPhase, onText, onDone, onError }) {
  const id = crypto.randomUUID();
  const context = new AudioContext();
  let stream;
  let source;
  let capture;
  let timer;
  let closed = false;
  let audioReleased = false;
  let stopping = false;
  let flushed = false;

  function releaseAudio() {
    if (audioReleased) return;
    audioReleased = true;
    source?.disconnect();
    capture?.disconnect();
    capture?.port.close();
    stream?.getTracks().forEach((track) => track.stop());
    if (context.state !== "closed") void context.close().catch(() => {});
  }

  function close() {
    closed = true;
    clearTimeout(timer);
    worker.removeEventListener("message", receive);
    worker.removeEventListener("error", workerError);
    releaseAudio();
  }

  function fail(error) {
    if (closed) return;
    close();
    worker.postMessage({ id, type: "cancel" });
    onError(error);
  }

  function workerError() {
    fail(new Error("Couldn’t load live speech recognition. Try the microphone again."));
  }

  function flush() {
    if (closed || flushed) return;
    flushed = true;
    clearTimeout(timer);
    releaseAudio();
    worker.postMessage({ id, type: "stop", sampleRate: context.sampleRate });
    timer = setTimeout(() => fail(new Error("Finishing speech recognition timed out. Try again.")), 30000);
  }

  function stop() {
    if (closed || stopping) return;
    stopping = true;
    if (!capture) {
      close();
      worker.postMessage({ id, type: "cancel" });
      onDone(false);
      return;
    }
    clearTimeout(timer);
    onPhase("finishing");
    source.disconnect();
    capture.port.postMessage("flush");
    timer = setTimeout(flush, 250);
  }

  function receive({ data }) {
    if (closed || data.id !== id) return;
    if (data.type === "ready") {
      clearTimeout(timer);
      try {
        capture = new AudioWorkletNode(context, "speech-capture", { channelCount: 1, channelCountMode: "explicit" });
        capture.port.onmessage = ({ data: samples }) => {
          if (samples === "flushed") flush();
          else if (!closed) worker.postMessage({ id, type: "audio", samples, sampleRate: context.sampleRate }, [samples.buffer]);
        };
        capture.onprocessorerror = () => fail(new Error("The microphone stopped recording. Try again."));
        source = context.createMediaStreamSource(stream);
        source.connect(capture);
        capture.connect(context.destination);
        onPhase("live");
        timer = setTimeout(stop, 60000);
      } catch (error) {
        fail(error);
      }
    } else if (data.type === "text") {
      onText(data.text, data.final);
    } else if (data.type === "done") {
      close();
      onDone(true);
    } else if (data.type === "error") {
      workerError();
    }
  }

  onPhase("permission");
  worker.addEventListener("message", receive);
  worker.addEventListener("error", workerError);
  const microphone = (async () => {
    const input = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    if (closed) input.getTracks().forEach((track) => track.stop());
    else stream = input;
  })();
  void Promise.all([microphone, context.resume()]).then(async () => {
    if (closed) return;
    onPhase("loading");
    stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => {
      fail(new Error("The microphone disconnected. Try again."));
    }, { once: true }));
    await context.audioWorklet.addModule(captureModule);
    if (closed) return;
    timer = setTimeout(workerError, 120000);
    worker.postMessage({ id, type: "start", language });
  }).catch(fail);

  return {
    stop,
    abort() {
      if (closed) return;
      close();
      worker.postMessage({ id, type: "cancel" });
    },
  };
}
