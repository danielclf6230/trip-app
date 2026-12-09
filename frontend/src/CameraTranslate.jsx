import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { translateLines, translationStatus } from "./api";
import { createOcrWorker, defaultOcrLanguage, fileCanvas, imageCanvas, ocrLanguages, recognizeImage } from "./ocr";
import { useCamera } from "./useCamera";
import { cameraMoved, lineRegion } from "./translationFrame";

const targets = [{ code: "yue", label: "Cantonese (繁體)" }, ...ocrLanguages];

function detectedLines(data) {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) => paragraph.lines),
  ).filter((line) => /\p{L}/u.test(line.text) && line.confidence >= 40)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)
    .slice(0, 25)
    .map((line) => ({ text: line.text.trim().slice(0, 300), box: line.bbox }));
}

function frameSignature(source, sample) {
  const width = source.videoWidth ?? source.width;
  const height = source.videoHeight ?? source.height;
  if (!width || !height) return null;
  const context = sample.getContext("2d", { willReadFrequently: true });
  context.drawImage(source, 0, 0, sample.width, sample.height);
  const { data } = context.getImageData(0, 0, sample.width, sample.height);
  return {
    aspect: Math.round(100 * width / height),
    levels: Array.from({ length: sample.width * sample.height }, (_, index) =>
      (data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3),
  };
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
  const [activeLine, setActiveLine] = useState(0);
  const [showOverlay, setShowOverlay] = useState(true);
  const preview = useRef(null);
  const frozen = useRef(null);
  const sourceImage = useRef(null);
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

  useLayoutEffect(() => {
    if (!frame || !preview.current) return;
    preview.current.getContext("2d").drawImage(frame.image, 0, 0);
  }, [frame]);

  function stopScan() {
    attempt.current?.abort();
    attempt.current = null;
    stop();
    setRunning(false);
    setStatus("");
    if (!sourceImage.current) setFrame(null);
  }

  useEffect(() => {
    if (!running) return undefined;
    function pauseWhenHidden() {
      if (document.visibilityState === "hidden") {
        attempt.current?.abort();
        attempt.current = null;
        stop();
        setRunning(false);
        if (!sourceImage.current) setFrame(null);
        setStatus("Camera paused.");
      }
    }
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => document.removeEventListener("visibilitychange", pauseWhenHidden);
  }, [running, stop]);

  async function scan(file, still = null) {
    const controller = new AbortController();
    attempt.current?.abort();
    stop();
    attempt.current = controller;
    const { signal } = controller;
    frozen.current = still;
    sourceImage.current = file || still;
    let translator;
    let worker;
    const cache = new Map();
    const sample = Object.assign(document.createElement("canvas"), { width: 32, height: 24 });
    let publishedSignature;
    let motionWatch;
    setRunning(true);
    setError("");
    setStatus("Preparing text recognition…");
    setFrame(null);
    setActiveLine(0);
    try {
      if (!file && !still && !await start()) {
        if (!signal.aborted) setStatus("");
        return;
      }
      signal.throwIfAborted();
      const selectedImage = still ?? (file ? await fileCanvas(file, 1800) : null);
      if (selectedImage) setFrame({ image: selectedImage, lines: [] });
      if (!selectedImage) {
        motionWatch = setInterval(() => {
          if (!publishedSignature || frozen.current || signal.aborted) return;
          const signature = frameSignature(video.current, sample);
          if (signature && cameraMoved(publishedSignature, signature)) {
            publishedSignature = null;
            setFrame(null);
            setStatus("Hold steady to read the text.");
          }
        }, 180);
      }
      translator = await translatorFor(from, to, online, signal);
      worker = await createOcrWorker(from, signal);
      signal.throwIfAborted();
      setStatus("Looking for text…");
      let previousSignature;
      let previousScan;
      do {
        const canvas = frozen.current ?? selectedImage ?? imageCanvas(video.current, 1440);
        const signature = frameSignature(canvas, sample);
        const snapshot = Boolean(selectedImage || frozen.current);
        const retry = !publishedSignature && Date.now() - previousScan > 3500;
        if (snapshot || !previousSignature || cameraMoved(previousSignature, signature) || retry) {
          previousSignature = signature;
          previousScan = Date.now();
          const lines = detectedLines(await recognizeImage(worker, canvas, signal, true));
          const pending = [...new Set(lines.map((line) => line.text))].filter((text) => !cache.has(text));
          if (pending.length) {
            if (cache.size + pending.length > 250) cache.clear();
            const requested = [...new Set(lines.map((line) => line.text))].filter((text) => !cache.has(text));
            const translated = await translator.translate(requested);
            requested.forEach((text, index) => cache.set(text, translated[index]));
          }
          signal.throwIfAborted();
          const current = snapshot ? null : frameSignature(video.current, sample);
          if (snapshot || (!frozen.current && current && !cameraMoved(signature, current))) {
            publishedSignature = !snapshot && lines.length ? signature : null;
            setActiveLine(0);
            setFrame(lines.length || snapshot ? {
              image: canvas, lines: lines.map((line) => ({ ...line, translated: cache.get(line.text) })),
            } : null);
            setStatus(lines.length ? "" : "No text found. Move closer or try brighter light.");
          }
          if (snapshot) break;
        }
        if (!frozen.current && !signal.aborted) {
          let wake;
          let interval;
          await new Promise((resolve) => {
            wake = resolve;
            interval = setTimeout(resolve, 700);
            signal.addEventListener("abort", wake, { once: true });
          }).finally(() => {
            clearTimeout(interval);
            signal.removeEventListener("abort", wake);
          });
        }
      } while (!signal.aborted && (frozen.current || video.current?.srcObject?.active));
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure?.message || String(failure));
        setStatus("");
        stop();
      }
    } finally {
      clearInterval(motionWatch);
      translator?.close?.();
      await worker?.terminate();
      if (attempt.current === controller) {
        setRunning(false);
        stop();
      }
    }
  }

  function freezeFrame() {
    const image = frame?.image ?? imageCanvas(video.current, 1800);
    if (frame?.lines.length) {
      sourceImage.current = image;
      stopScan();
      return;
    }
    frozen.current = image;
    sourceImage.current = image;
    setFrame({ image, lines: [] });
    setStatus("Reading the captured frame…");
    stop();
  }

  function changeLanguage(setLanguage, value) {
    setLanguage(value);
    setFrame((current) => current ? { ...current, lines: [] } : null);
  }

  const lines = frame?.lines ?? [];
  const selected = lines[activeLine];
  const region = selected && lineRegion(selected.box, frame.image.width, frame.image.height);
  return <section className="camera-translate" aria-labelledby="translate-heading">
    <header><h2 id="translate-heading">Camera translation</h2>
      <p>Hold the camera steady to translate. Freeze the frame to read small or crowded text.</p>
    </header>
    <div className="translate-controls">
      <label>Text language <select value={from} disabled={running} onChange={(event) => changeLanguage(setFrom, event.target.value)}>
        {ocrLanguages.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
      </select></label>
      <label>Translate to <select value={to} disabled={running} onChange={(event) => changeLanguage(setTo, event.target.value)}>
        {targets.map(({ code, label }) => <option value={code} key={code}>{label}</option>)}
      </select></label>
      <div className="trip-tool-actions">
        {running ? <button className="outline-btn" type="button" onClick={stopScan}>Stop</button>
          : <button className="primary-btn" type="button" disabled={online === null} onClick={() => void scan(null)}>{sourceImage.current ? "Resume camera" : "Start camera"}</button>}
        <label className="outline-btn trip-file-button">Choose photo
          <input type="file" accept="image/*" disabled={online === null || running} onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) void scan(file);
          }} />
        </label>
        {!running && sourceImage.current && !lines.length && <button type="button" className="outline-btn" onClick={() => {
          const source = sourceImage.current;
          if (source instanceof File) void scan(source);
          else void scan(null, source);
        }}>Translate again</button>}
      </div>
    </div>
    {online && <p className="translate-privacy">The camera image stays on this device. Recognized text is sent to the translation service.</p>}
    {online === false && !globalThis.Translator && from !== to && <p role="status">Translation is unavailable until the trip server is configured.</p>}
    <div className="translate-frame" hidden={camera === "off" && !frame}>
      <video ref={video} muted playsInline className={frame ? "translate-video-behind-frame" : ""} aria-label="Live camera feed" />
      {frame && <canvas ref={preview} width={frame.image.width} height={frame.image.height} aria-label="Scanned menu or sign" />}
      {frame && showOverlay && lines.map(({ box, text }, index) => {
        const area = lineRegion(box, frame.image.width, frame.image.height);
        return <button key={index} type="button" className="translate-region" aria-label={"Select original line " + (index + 1) + ": " + text}
          aria-pressed={index === activeLine} onClick={() => setActiveLine(index)} style={{
            left: area.left + "%", top: area.top + "%", width: area.width + "%", height: area.height + "%",
          }} />;
      })}
      {region && showOverlay && <span className="translate-label" aria-hidden="true" style={{
        left: Math.min(region.left, 52) + "%",
        ...(region.top > 13
          ? { bottom: 100 - region.top + "%" }
          : { top: region.top + region.height + "%" }),
      }}>{selected.translated}</span>}
    </div>
    {(camera === "on" || lines.length > 0) && <div className="trip-tool-actions translate-preview-actions">
      {camera === "on" && <button type="button" className="primary-btn" onClick={freezeFrame}>Freeze frame</button>}
      {lines.length > 0 && <button type="button" className="outline-btn" onClick={() => setShowOverlay(!showOverlay)}>
        {showOverlay ? "Show original" : "Show overlay"}
      </button>}
    </div>}
    {status && <p role="status">{status}</p>}
    {(error || cameraError) && <p className="import-error" role="alert">{error || cameraError}</p>}
    {!!lines.length && <section className="translation-transcript" aria-label="Translated text">
      <h3>Translated text</h3>
      <ol>{lines.map((line, index) => <li key={index}>
        <button type="button" aria-pressed={index === activeLine} onClick={() => setActiveLine(index)}>
          <strong dir="auto">{line.translated}</strong><span dir="auto">{line.text}</span>
        </button>
      </li>)}</ol>
    </section>}
  </section>;
}
