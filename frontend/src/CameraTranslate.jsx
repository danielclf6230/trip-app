import { useEffect, useRef, useState } from "react";
import { translateLines, translationStatus } from "./api";
import { createOcrWorker, defaultOcrLanguage, fileCanvas, imageCanvas, ocrLanguages, recognizeImage } from "./ocr";
import { useCamera } from "./useCamera";

const targets = [{ code: "yue", label: "Cantonese (繁體)" }, ...ocrLanguages];

function detectedLines(data) {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  ).filter((line) => /\p{L}/u.test(line.text) && line.confidence >= 40)
    .slice(0, 25)
    .map((line) => ({ text: line.text.trim().slice(0, 300), box: line.bbox }));
}

function frameSignature(canvas) {
  const sample = document.createElement("canvas");
  sample.width = 16;
  sample.height = 12;
  const context = sample.getContext("2d", { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, 16, 12);
  const { data } = context.getImageData(0, 0, 16, 12);
  return Array.from({ length: 192 }, (_, index) =>
    (data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3,
  );
}

async function translatorFor(from, to, online, signal) {
  if (from === to) return { translate: async (lines) => lines };
  if (online) return { translate: async (lines) => (await translateLines(from, to, lines, signal)).lines };
  if (globalThis.Translator) {
    const pair = { sourceLanguage: from, targetLanguage: to };
    const available = await globalThis.Translator.availability(pair);
    if (available !== "unavailable") {
      const engine = await globalThis.Translator.create({ ...pair, signal });
      return {
        translate: (lines) => Promise.all(lines.map((text) => engine.translate(text, { signal }))),
        close: () => engine.destroy(),
      };
    }
  }
  throw new Error("This language pair needs online translation. The trip server has no translator configured.");
}

export default function CameraTranslate({ trip }) {
  const [from, setFrom] = useState(() => defaultOcrLanguage(trip));
  const [to, setTo] = useState(() => defaultOcrLanguage(trip) === "en" ? "yue" : "en");
  const [online, setOnline] = useState(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [frame, setFrame] = useState(null);
  const [photo, setPhoto] = useState("");
  const attempt = useRef(null);
  const { video, camera, cameraError, start, stop } = useCamera();

  useEffect(() => {
    let alive = true;
    translationStatus().then(({ configured }) => {
      if (alive) setOnline(configured);
    }).catch(() => {
      if (alive) setOnline(false);
    });
    return () => {
      alive = false;
      attempt.current?.abort();
    };
  }, []);

  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo); }, [photo]);

  function stopScan() {
    attempt.current?.abort();
    attempt.current = null;
    stop();
    setRunning(false);
    setStatus("");
    setFrame(null);
  }

  useEffect(() => {
    if (!running) return undefined;
    function pauseWhenHidden() {
      if (document.visibilityState === "hidden") {
        attempt.current?.abort();
        attempt.current = null;
        stop();
        setRunning(false);
        setFrame(null);
        setStatus("Camera paused.");
      }
    }
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => document.removeEventListener("visibilitychange", pauseWhenHidden);
  }, [running, stop]);

  async function scan(file) {
    const controller = new AbortController();
    attempt.current?.abort();
    stop();
    attempt.current = controller;
    const { signal } = controller;
    let translator;
    let worker;
    let interval;
    const cache = new Map();
    setRunning(true);
    setError("");
    setStatus("Preparing text recognition…");
    setFrame(null);
    setPhoto(file ? URL.createObjectURL(file) : "");
    try {
      translator = await translatorFor(from, to, online, signal);
      signal.throwIfAborted();
      if (!file && !await start()) {
        if (!signal.aborted) setStatus("");
        return;
      }
      worker = await createOcrWorker(from, signal);
      signal.throwIfAborted();
      setStatus("Looking for text…");
      let imageSignature = null;
      let lastRead = 0;
      do {
        const canvas = file ? await fileCanvas(file, 1500) : imageCanvas(video.current, 1050);
        const signature = frameSignature(canvas);
        const difference = imageSignature && signature.reduce((sum, value, index) =>
          sum + Math.abs(value - imageSignature[index]), 0,
        ) / signature.length;
        if (imageSignature === null || difference > 3 || Date.now() - lastRead > 8000) {
          if (difference > 18) setFrame(null);
          imageSignature = signature;
          lastRead = Date.now();
          const lines = detectedLines(await recognizeImage(worker, canvas, signal, true));
          const pending = [...new Set(lines.map((line) => line.text))].filter((text) => !cache.has(text));
          if (pending.length) {
            if (cache.size + pending.length > 250) cache.clear();
            const requested = [...new Set(lines.map((line) => line.text))].filter((text) => !cache.has(text));
            const translated = await translator.translate(requested);
            requested.forEach((text, index) => cache.set(text, translated[index]));
          }
          signal.throwIfAborted();
          setFrame({
            width: canvas.width, height: canvas.height,
            lines: lines.map((line) => ({ ...line, translated: cache.get(line.text) })),
          });
          setStatus(lines.length ? "" : "No text found. Move closer or try brighter light.");
        }
        if (!file && !signal.aborted) {
          let wake;
          await new Promise((resolve) => {
            wake = resolve;
            interval = setTimeout(resolve, 1700);
            signal.addEventListener("abort", wake, { once: true });
          }).finally(() => {
            clearTimeout(interval);
            signal.removeEventListener("abort", wake);
          });
        }
      } while (!file && !signal.aborted && video.current?.srcObject?.active);
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure?.message || String(failure));
        setStatus("");
        stop();
      }
    } finally {
      translator?.close?.();
      await worker?.terminate();
      if (attempt.current === controller) {
        setRunning(false);
        if (!file) stop();
      }
    }
  }

  const visible = camera !== "off" || photo;
  return <section className="camera-translate" aria-labelledby="translate-heading">
    <header><h2 id="translate-heading">Camera translation</h2>
      <p>Point the camera at a menu or sign. Translated text appears over the original as the view updates.</p>
    </header>
    <div className="translate-controls">
      <label>Text language <select value={from} disabled={running} onChange={(event) => { setFrom(event.target.value); setFrame(null); }}>
        {ocrLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
      </select></label>
      <label>Translate to <select value={to} disabled={running} onChange={(event) => { setTo(event.target.value); setFrame(null); }}>
        {targets.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
      </select></label>
      <div className="trip-tool-actions">
        {running ? <button className="outline-btn" type="button" onClick={stopScan}>Stop</button>
          : <button className="primary-btn" type="button" disabled={online === null} onClick={() => void scan(null)}>Start camera</button>}
        <label className="outline-btn trip-file-button">Choose photo
          <input type="file" accept="image/*" disabled={online === null || running} onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) void scan(file);
          }} />
        </label>
      </div>
    </div>
    {online && <p className="translate-privacy">The camera image stays on this device. Recognized text is sent to the translation service.</p>}
    {online === false && !globalThis.Translator && from !== to && <p role="status">Translation is unavailable until the trip server is configured.</p>}
    <div className="translate-frame" hidden={!visible}>
      <video ref={video} muted playsInline hidden={Boolean(photo)} aria-label="Live camera feed" />
      {photo && <img src={photo} alt="Menu or sign to translate" />}
      {frame?.lines.map(({ translated, box }, index) => {
        const left = Math.max(0, Math.min(82, 100 * box.x0 / frame.width));
        return <span key={index} className="translate-label" aria-hidden="true" style={{
          left: left + "%", top: Math.max(0, Math.min(90, 100 * box.y0 / frame.height)) + "%",
          minWidth: Math.min(100 - left, 100 * (box.x1 - box.x0) / frame.width) + "%",
          maxWidth: (100 - left) + "%",
        }}>{translated}</span>;
      })}
    </div>
    {status && <p role="status">{status}</p>}
    {(error || cameraError) && <p className="import-error" role="alert">{error || cameraError}</p>}
    {!!frame?.lines.length && <details className="translation-transcript">
      <summary>Read translated text</summary>
      <ol>{frame.lines.map((line, index) => <li key={index}><strong>{line.translated}</strong><span>{line.text}</span></li>)}</ol>
    </details>}
  </section>;
}
